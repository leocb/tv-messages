package dev.leocb.tvmsg.sync

import dev.leocb.tvmsg.data.DeviceStore
import dev.leocb.tvmsg.data.HistoryStore
import dev.leocb.tvmsg.net.RelayClient
import dev.leocb.tvmsg.proto.B64
import dev.leocb.tvmsg.proto.Protocol
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Pulls the inbox, verifies and decrypts each message, stores it, and acks.
 * Idempotent: a message already in history is acked and skipped, so a crash
 * mid-download costs nothing more than a re-fetch.
 */
class SyncEngine(
  private val store: DeviceStore,
  private val history: HistoryStore,
  /** Called once per newly decrypted message, on the polling thread. */
  private val onArrival: () -> Unit = {},
) {
  private val mutex = Mutex()
  @Volatile private var notifyRegistered = false

  suspend fun pollOnce(): List<HistoryStore.Entry> = mutex.withLock {
    val pairing = store.pairing ?: return emptyList()
    if (pairing.peers.isEmpty()) return emptyList()

    val client = RelayClient(pairing.relay, pairing.token)

    if (!notifyRegistered) {
      notifyRegistered = true
      runCatching {
        client.registerNotifyToken(Protocol.sha256Hex(store.notifyToken.toByteArray()))
      }
    }

    val inbox = client.inbox()
    val added = mutableListOf<HistoryStore.Entry>()

    for (index in 0 until inbox.length()) {
      val message = inbox.getJSONObject(index)
      val id = message.getString("id")

      if (history.exists(id)) {
        runCatching { client.ack(id, "played") }
        continue
      }

      val frames = message.optInt("frames", 1)
      val blob = try {
        val parts = Array(frames) { client.frame(id, it) }
        val size = parts.sumOf { it.size }
        val joined = ByteArray(size)
        var offset = 0
        for (part in parts) {
          System.arraycopy(part, 0, joined, offset, part.size)
          offset += part.size
        }
        joined
      } catch (error: Exception) {
        continue // transient: retry on the next poll
      }

      val candidates = pairing.peers.map {
        Protocol.Candidate(it.deviceId, B64.decode(it.authKey), it.lastSeq)
      }

      val expectedSha = message.optString("plain_sha256").takeIf { it.isNotEmpty() }

      var opened = runCatching {
        Protocol.open(blob, store.identity, candidates, expectedSha)
      }.getOrNull()

      if (opened == null) {
        // A reinstall starts the sender's sequence again at 1, so the stored
        // lastSeq would reject every message as a replay. Retry once without the
        // ordering check: the MAC still has to verify against the paired key, and
        // duplicates are caught earlier by history.exists(id).
        opened = runCatching {
          Protocol.open(blob, store.identity, candidates.map { it.copy(lastSeq = -1) }, expectedSha)
        }.onSuccess {
          android.util.Log.i("tvmsg", "accepted seq ${it.header.seq} below stored lastSeq (sender reset)")
        }.getOrNull()
      }

      if (opened == null) {
        android.util.Log.w("tvmsg", "open failed for $id")
        // A message we cannot authenticate must not retry forever: ack it so the
        // relay releases the ciphertext.
        runCatching { client.ack(id, "played") }
        continue
      }

      pairing.peers.firstOrNull { it.deviceId == opened.fromDeviceId }?.let {
        store.updateLastSeq(it, opened.header.seq)
      }

      val entry = history.save(
        id = id,
        fromName = opened.fromName.ifBlank { "Phone" },
        urgency = opened.header.urgency,
        items = opened.items,
      )
      android.util.Log.i("tvmsg", "stored ${entry.items.map { it.type }.joinToString(",")}")
      added.add(entry)
      runCatching { onArrival() }

      runCatching { client.ack(id, "displayed") }
    }

    added
  }

  suspend fun ackPlayed(id: String) {
    val pairing = store.pairing ?: return
    runCatching { RelayClient(pairing.relay, pairing.token).ack(id, "played") }
  }
}