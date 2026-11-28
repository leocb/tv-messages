package dev.leocb.tvmsg.data

import android.content.Context
import dev.leocb.tvmsg.proto.Protocol
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * History is kept as metadata in one JSON file plus one binary file per media
 * item, which keeps memory flat even with a large history.
 */
class HistoryStore(context: Context) {
  private val root = File(context.filesDir, "history").apply { mkdirs() }
  private val indexFile = File(root, "index.json")

  data class StoredItem(
    val type: String,
    val text: String?,
    val mime: String?,
    val width: Int,
    val height: Int,
    val durationMs: Long,
    val file: String?,
    /** Peak-normalisation gain from the sender, in millibels. */
    val gainMillibel: Int = 0,
  )

  data class Entry(
    val id: String,
    val fromName: String,
    val receivedAt: Long,
    val urgency: String,
    val played: Boolean,
    val items: MutableList<StoredItem>,
  ) {
    fun preview(): String =
      items.firstOrNull { it.type == "text" }?.text
        ?: items.firstOrNull()?.let { item ->
          when (item.type) {
            "image" -> "Photo"
            "audio" -> "Voice message"
            else -> "Message"
          }
        }
        ?: "Message"
  }

  @Synchronized
  fun all(): List<Entry> {
    if (!indexFile.exists()) return emptyList()
    return try {
      val array = JSONArray(indexFile.readText())
      (0 until array.length()).map { decode(array.getJSONObject(it)) }.sortedByDescending { it.receivedAt }
    } catch (error: Exception) {
      emptyList()
    }
  }

  @Synchronized
  fun exists(id: String): Boolean = all().any { it.id == id }

  @Synchronized
  fun save(id: String, fromName: String, urgency: String, items: List<Protocol.Item>): Entry {
    val entryDir = File(root, id).apply { mkdirs() }
    val stored = mutableListOf<StoredItem>()

    items.forEachIndexed { index, item ->
      when (item) {
        is Protocol.Item.Text -> stored.add(
          StoredItem(type = "text", text = item.text, mime = null, width = 0, height = 0, durationMs = 0, file = null),
        )
        is Protocol.Item.Image -> {
          val file = File(entryDir, "$index.img")
          file.writeBytes(item.bytes)
          stored.add(
            StoredItem("image", null, item.mime, item.width, item.height, 0, file.absolutePath),
          )
        }
        is Protocol.Item.Audio -> {
          val file = File(entryDir, "$index.audio")
          file.writeBytes(item.bytes)
          stored.add(
            StoredItem(
              type = "audio",
              text = null,
              mime = item.mime,
              width = 0,
              height = 0,
              durationMs = item.durationMs,
              file = file.absolutePath,
              gainMillibel = item.gainMillibel,
            ),
          )
        }
      }
    }

    val entry = Entry(id, fromName, System.currentTimeMillis(), urgency, played = false, items = stored)
    val list = all().toMutableList()
    list.removeAll { it.id == id }
    list.add(entry)
    writeIndex(list)
    purge()
    return entry
  }

  @Synchronized
  fun markPlayed(id: String) {
    val list = all().toMutableList()
    val index = list.indexOfFirst { it.id == id }
    if (index < 0) return
    list[index] = list[index].copy(played = true)
    writeIndex(list)
  }

  @Synchronized
  fun delete(id: String) {
    val list = all().filterNot { it.id == id }
    File(root, id).deleteRecursively()
    writeIndex(list)
  }

  @Synchronized
  fun clear() {
    root.listFiles()?.forEach { it.deleteRecursively() }
    root.mkdirs()
    writeIndex(emptyList())
  }

  fun bytes(item: StoredItem): ByteArray? = item.file?.let { File(it).takeIf(File::exists)?.readBytes() }

  /** 30 days, then a 500 MB cap. */
  @Synchronized
  private fun purge() {
    val cutoff = System.currentTimeMillis() - 30L * 24 * 60 * 60 * 1000
    var list = all().toMutableList()
    val expired = list.filter { it.receivedAt < cutoff }
    expired.forEach { File(root, it.id).deleteRecursively() }
    list.removeAll(expired.toSet())

    var total = list.sumOf { entrySize(it) }
    while (total > MAX_BYTES && list.isNotEmpty()) {
      val oldest = list.removeAt(list.lastIndex)
      File(root, oldest.id).deleteRecursively()
      total -= entrySize(oldest)
    }
    writeIndex(list)
  }

  private fun entrySize(entry: Entry): Long =
    entry.items.sumOf { it.file?.let { path -> File(path).length() } ?: 0L }

  private fun writeIndex(list: List<Entry>) {
    val array = JSONArray()
    for (entry in list.sortedBy { it.receivedAt }) {
      array.put(
        JSONObject()
          .put("id", entry.id)
          .put("fromName", entry.fromName)
          .put("receivedAt", entry.receivedAt)
          .put("urgency", entry.urgency)
          .put("played", entry.played)
          .put("items", JSONArray().apply {
            for (item in entry.items) {
              put(
                JSONObject()
                  .put("type", item.type)
                  .put("text", item.text)
                  .put("mime", item.mime)
                  .put("width", item.width)
                  .put("height", item.height)
                  .put("durationMs", item.durationMs)
                  .put("gainMillibel", item.gainMillibel)
                  .put("file", item.file),
              )
            }
          }),
      )
    }
    indexFile.writeText(array.toString())
  }

  private fun decode(json: JSONObject): Entry {
    val items = mutableListOf<StoredItem>()
    val array = json.optJSONArray("items") ?: JSONArray()
    for (index in 0 until array.length()) {
      val item = array.getJSONObject(index)
      items.add(
        StoredItem(
          type = item.getString("type"),
          text = item.optString("text").takeIf { it.isNotEmpty() },
          mime = item.optString("mime").takeIf { it.isNotEmpty() },
          width = item.optInt("width"),
          height = item.optInt("height"),
          durationMs = item.optLong("durationMs"),
          file = item.optString("file").takeIf { it.isNotEmpty() },
          gainMillibel = item.optInt("gainMillibel"),
        ),
      )
    }
    return Entry(
      id = json.getString("id"),
      fromName = json.optString("fromName", "Phone"),
      receivedAt = json.optLong("receivedAt"),
      urgency = json.optString("urgency", "normal"),
      played = json.optBoolean("played"),
      items = items,
    )
  }

  private companion object {
    const val MAX_BYTES = 500L * 1024 * 1024
  }
}