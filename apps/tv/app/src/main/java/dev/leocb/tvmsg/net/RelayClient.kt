package dev.leocb.tvmsg.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.net.HttpURLConnection
import java.net.URL

class RelayException(message: String, val status: Int = 0) : Exception(message)

/** Minimal HTTP client. No third-party networking stack, which keeps the APK small. */
class RelayClient(base: String, private val token: String? = null) {
  private val root = base.trimEnd('/')

  suspend fun json(
    method: String,
    path: String,
    body: JSONObject? = null,
  ): JSONObject = JSONObject(String(request(method, path, body), Charsets.UTF_8))

  suspend fun request(
    method: String,
    path: String,
    body: JSONObject? = null,
    payload: ByteArray? = null,
  ): ByteArray = withContext(Dispatchers.IO) {
    val connection = (URL("$root$path").openConnection() as HttpURLConnection).apply {
      requestMethod = method
      connectTimeout = 15_000
      readTimeout = 30_000
      instanceFollowRedirects = false
      setRequestProperty("accept", "application/json")
      token?.let { setRequestProperty("authorization", "Bearer $it") }
      when {
        payload != null -> {
          doOutput = true
          setRequestProperty("content-type", "application/octet-stream")
          setFixedLengthStreamingMode(payload.size)
        }
        body != null -> {
          doOutput = true
          setRequestProperty("content-type", "application/json")
        }
      }
    }

    try {
      if (payload != null) connection.outputStream.use { it.write(payload) }
      else if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray()) }

      val status = connection.responseCode
      val stream = if (status in 200..299) connection.inputStream else connection.errorStream
      val bytes = stream?.let { BufferedInputStream(it).use(BufferedInputStream::readBytes) } ?: ByteArray(0)

      if (status !in 200..299) {
        val message = try {
          JSONObject(String(bytes, Charsets.UTF_8)).optString("error", "request failed")
        } catch (error: Exception) {
          "request failed ($status)"
        }
        throw RelayException(message, status)
      }
      bytes
    } finally {
      connection.disconnect()
    }
  }

  // ------------------------------------------------------------------ endpoints

  suspend fun createRoom(name: String, publicKey: String, tokenHash: String, tvId: String): JSONObject =
    json(
      "POST",
      "/v1/pair/room",
      JSONObject()
        .put("tv_id", tvId)
        .put("name", name)
        .put("pub_key", publicKey)
        .put("token_hash", tokenHash),
    )

  suspend fun roomStatus(room: String): JSONObject = json("GET", "/v1/pair/room/$room")

  suspend fun approve(room: String): JSONObject = json("POST", "/v1/pair/room/$room/approve")

  suspend fun registerNotifyToken(tokenHash: String) {
    json("POST", "/v1/notify-token", JSONObject().put("token_hash", tokenHash))
  }

  suspend fun inbox(): JSONArray = json("GET", "/v1/inbox").optJSONArray("messages") ?: JSONArray()

  suspend fun frame(id: String, index: Int): ByteArray = request("GET", "/v1/msg/$id/frame/$index")

  suspend fun ack(id: String, stage: String): JSONObject =
    json("POST", "/v1/msg/$id/ack", JSONObject().put("stage", stage))

  suspend fun devices(): JSONArray = json("GET", "/v1/devices").optJSONArray("devices") ?: JSONArray()

  suspend fun unpair(id: String) {
    request("DELETE", "/v1/devices/$id")
  }
}