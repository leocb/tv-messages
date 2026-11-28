package dev.leocb.tvmsg.proto

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * Asserted against packages/protocol/test/vectors.json, the same fixture the
 * TypeScript implementation checks. If these pass, the Android app can read
 * anything the phone produces.
 */
class ProtocolVectorTest {
  private val vectors: JSONObject = JSONObject(findVectors().readText())

  @Test
  fun `pairing key matches the phone`() {
    val phone = vectors.getJSONObject("phone")
    val tv = vectors.getJSONObject("tv")
    val phoneIdentity = Protocol.identityFromJwk(phone.getJSONObject("privateJwk"))
    val tvIdentity = Protocol.identityFromJwk(tv.getJSONObject("privateJwk"))

    val fromPhone = Protocol.deriveAuthKey(phoneIdentity, B64.decode(tv.getString("publicKey")))
    val fromTv = Protocol.deriveAuthKey(tvIdentity, B64.decode(phone.getString("publicKey")))

    val expected = vectors.getJSONObject("expected").getString("authKey")
    assertEquals(expected, B64.encode(fromPhone))
    assertEquals(expected, B64.encode(fromTv))
  }

  @Test
  fun `pairing code matches the phone`() {
    val tv = vectors.getJSONObject("tv")
    val phone = vectors.getJSONObject("phone")
    val code = Protocol.pairingCode(
      tvId = tv.getString("id"),
      tvPublic = B64.decode(tv.getString("publicKey")),
      phoneId = phone.getString("id"),
      phonePublic = B64.decode(phone.getString("publicKey")),
      room = vectors.getString("room"),
    )
    assertEquals(vectors.getJSONObject("expected").getString("pairCode"), code)
  }

  @Test
  fun `decrypts the sealed vector`() {
    val expected = vectors.getJSONObject("expected")
    val tvIdentity = Protocol.identityFromJwk(vectors.getJSONObject("tv").getJSONObject("privateJwk"))
    val phoneIdentity = Protocol.identityFromJwk(vectors.getJSONObject("phone").getJSONObject("privateJwk"))
    val phoneAuthKey = Protocol.deriveAuthKey(phoneIdentity, B64.decode(vectors.getJSONObject("tv").getString("publicKey")))

    val opened = Protocol.open(
      blob = B64.decode(expected.getString("blob")),
      identity = tvIdentity,
      candidates = listOf(
        Protocol.Candidate(
          deviceId = vectors.getJSONObject("phone").getString("id"),
          authKey = phoneAuthKey,
          lastSeq = 0,
        ),
      ),
      expectedSha256 = expected.getString("payloadSha256"),
    )

    assertEquals("Leo", opened.fromName)
    assertEquals("interrupt", opened.header.urgency)
    assertEquals(3, opened.items.size)

    val text = opened.items[0] as Protocol.Item.Text
    assertEquals("Dinner at 7. Bring the good bread.", text.text)

    val image = opened.items[1] as Protocol.Item.Image
    assertEquals(1920, image.width)
    assertEquals(1080, image.height)
    assertEquals(vectors.getJSONObject("message").getString("imageB64"), B64.encode(image.bytes))

    val audio = opened.items[2] as Protocol.Item.Audio
    assertEquals(8400L, audio.durationMs)
  }

  @Test
  fun `rejects a replay`() {
    val expected = vectors.getJSONObject("expected")
    val tvIdentity = Protocol.identityFromJwk(vectors.getJSONObject("tv").getJSONObject("privateJwk"))
    val phoneIdentity = Protocol.identityFromJwk(vectors.getJSONObject("phone").getJSONObject("privateJwk"))
    val authKey = Protocol.deriveAuthKey(phoneIdentity, B64.decode(vectors.getJSONObject("tv").getString("publicKey")))

    try {
      Protocol.open(
        blob = B64.decode(expected.getString("blob")),
        identity = tvIdentity,
        candidates = listOf(
          Protocol.Candidate(
            deviceId = "x",
            authKey = authKey,
            lastSeq = vectors.getJSONObject("message").getLong("seq"),
          ),
        ),
        expectedSha256 = expected.getString("payloadSha256"),
      )
      fail("expected a replay rejection")
    } catch (error: Protocol.ProtocolException) {
      assertTrue(error.message!!.contains("replayed"))
    }
  }

  @Test
  fun `rejects a tampered blob`() {
    val expected = vectors.getJSONObject("expected")
    val tvIdentity = Protocol.identityFromJwk(vectors.getJSONObject("tv").getJSONObject("privateJwk"))
    val phoneIdentity = Protocol.identityFromJwk(vectors.getJSONObject("phone").getJSONObject("privateJwk"))
    val authKey = Protocol.deriveAuthKey(phoneIdentity, B64.decode(vectors.getJSONObject("tv").getString("publicKey")))

    val blob = B64.decode(expected.getString("blob"))
    blob[blob.size - 1] = (blob[blob.size - 1].toInt() xor 1).toByte()

    try {
      Protocol.open(
        blob = blob,
        identity = tvIdentity,
        candidates = listOf(Protocol.Candidate("x", authKey, 0)),
        expectedSha256 = expected.getString("payloadSha256"),
      )
      fail("expected an authentication failure")
    } catch (error: Protocol.ProtocolException) {
      assertTrue(error.message!!.contains("paired device"))
    }
  }

  private fun findVectors(): File {
    var directory: File? = File(".").absoluteFile
    repeat(6) {
      val candidate = File(directory, "packages/protocol/test/vectors.json")
      if (candidate.exists()) return candidate
      directory = directory?.parentFile
    }
    throw IllegalStateException("vectors.json not found from ${File(".").absolutePath}")
  }
}