package dev.leocb.tvmsg.proto

import org.json.JSONObject
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SignatureException
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * tvmsg protocol v1, Android side. See docs/protocol.md.
 *
 * Uses only JCA primitives (P-256 ECDH, HKDF-SHA256, AES-256-GCM, HMAC-SHA256) so
 * there is no native crypto dependency — which matters on a 32-bit TV build.
 */
object Protocol {
  const val FRAME_BYTES = 1024 * 1024
  private const val AUTH_INFO = "tvmsg/auth/v1"
  private const val MSG_INFO = "tvmsg/msg/v1"
  private const val AAD_PREFIX = "tvmsg/msg/v1"
  private const val PAIR_PREFIX = "tvmsg/pair/v1"

  /** DER SubjectPublicKeyInfo prefix for a P-256 uncompressed point. */
  private val SPKI_PREFIX = byteArrayOf(
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(),
    0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(),
    0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
  )

  class ProtocolException(message: String) : Exception(message)

  class Identity(val privateKey: PrivateKey, val publicRaw: ByteArray) {
    fun publicB64(): String = B64.encode(publicRaw)
    fun privatePkcs8(): ByteArray = privateKey.encoded

    companion object {
      fun generate(): Identity {
        val generator = KeyPairGenerator.getInstance("EC")
        generator.initialize(ECGenParameterSpec("secp256r1"))
        val pair = generator.generateKeyPair()
        return Identity(pair.private, rawPublic(pair.public))
      }

      fun fromPkcs8(pkcs8: ByteArray): Identity {
        val key = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(pkcs8))
        val public = derivePublicFromPrivate(key)
        return Identity(key, public)
      }

      /** The public point can be recovered from the private key's DER (it embeds it). */
      private fun derivePublicFromPrivate(key: PrivateKey): ByteArray {
        // PKCS#8 for EC carries the public key in an optional [1] element, which the
        // JDK includes. Fall back to computing it if a provider omits it.
        val encoded = key.encoded
        val index = indexOfPoint(encoded)
        if (index >= 0 && encoded.size - index >= 65) {
          return encoded.copyOfRange(index, index + 65)
        }
        throw ProtocolException("cannot recover the public key from this private key")
      }

      private fun indexOfPoint(encoded: ByteArray): Int {
        var index = 0
        while (index + 65 <= encoded.size) {
          if (encoded[index] == 0x04.toByte() && index + 65 == encoded.size) return index
          index += 1
        }
        return -1
      }

      private fun rawPublic(key: PublicKey): ByteArray {
        val encoded = key.encoded
        if (encoded.size == 91) return encoded.copyOfRange(26, 91)
        if (encoded.size == 65) return encoded
        throw ProtocolException("unexpected EC public key encoding (${encoded.size} bytes)")
      }

      fun publicKey(raw: ByteArray): PublicKey {
        require(raw.size == 65 && raw[0] == 0x04.toByte()) { "not an uncompressed P-256 point" }
        return KeyFactory.getInstance("EC")
          .generatePublic(X509EncodedKeySpec(SPKI_PREFIX + raw))
      }
    }
  }

  data class Candidate(val deviceId: String, val authKey: ByteArray, val lastSeq: Long)

  sealed class Item {
    data class Text(val text: String) : Item()
    data class Image(val bytes: ByteArray, val mime: String, val width: Int, val height: Int, val sha256: String) : Item()
    data class Audio(
      val bytes: ByteArray,
      val mime: String,
      val durationMs: Long,
      val sha256: String,
      /** Player gain from the sender's peak measurement; negative attenuates. */
      val gainMillibel: Int,
    ) : Item()
  }

  data class Header(
    val id: String,
    val to: String,
    val from: String,
    val sent: Long,
    val seq: Long,
    val urgency: String,
    val eph: String,
    val nonce: String,
    val mac: String,
  )

  data class Opened(
    val header: Header,
    val fromDeviceId: String,
    val fromName: String,
    val items: List<Item>,
  )

  // ------------------------------------------------------------------ pairing

  fun deriveAuthKey(identity: Identity, peerPublic: ByteArray): ByteArray {
    val shared = ecdh(identity.privateKey, peerPublic)
    return hkdf(shared, ByteArray(0), AUTH_INFO.toByteArray(), 32)
  }

  fun pairingCode(
    tvId: String,
    tvPublic: ByteArray,
    phoneId: String,
    phonePublic: ByteArray,
    room: String,
  ): String {
    val transcript = listOf(
      PAIR_PREFIX, tvId, B64.encode(tvPublic), phoneId, B64.encode(phonePublic), room,
    ).joinToString("|")
    val digest = sha256(transcript.toByteArray())
    val value = ((digest[0].toLong() and 0xff) shl 24) or
      ((digest[1].toLong() and 0xff) shl 16) or
      ((digest[2].toLong() and 0xff) shl 8) or
      (digest[3].toLong() and 0xff)
    return (value % 1_000_000L).toString().padStart(6, '0')
  }

  // ------------------------------------------------------------------- opening

  fun open(blob: ByteArray, identity: Identity, candidates: List<Candidate>, expectedSha256: String?): Opened {
    if (blob.size < 4 + 16) throw ProtocolException("blob is truncated")

    val headerLength = readInt(blob, 0)
    if (headerLength <= 0 || headerLength > 4096 || blob.size < 4 + headerLength + 16) {
      throw ProtocolException("invalid header length")
    }

    val headerJson = String(blob, 4, headerLength, Charsets.UTF_8)
    val json = try {
      JSONObject(headerJson)
    } catch (error: Exception) {
      throw ProtocolException("header is not JSON")
    }
    if (json.optInt("v", 0) != 1) throw ProtocolException("unsupported version")

    val header = Header(
      id = json.getString("id"),
      to = json.getString("to"),
      from = json.getString("from"),
      sent = json.getLong("sent"),
      seq = json.getLong("seq"),
      urgency = json.getString("urgency"),
      eph = json.getString("eph"),
      nonce = json.getString("nonce"),
      mac = json.getString("mac"),
    )

    val ciphertext = blob.copyOfRange(4 + headerLength, blob.size)
    val aad = buildAad(header)
    val mac = B64.decode(header.mac)
    val signed = aad + ciphertext

    val candidate = candidates.firstOrNull { timingSafeEqual(hmac(it.authKey, signed), mac) }
      ?: throw ProtocolException("message is not from a paired device")
    if (header.seq <= candidate.lastSeq) {
      throw ProtocolException("replayed seq ${header.seq} (last ${candidate.lastSeq})")
    }

    val shared = ecdh(identity.privateKey, B64.decode(header.eph))
    val key = hkdf(shared, B64.decode(header.nonce), MSG_INFO.toByteArray(), 32)

    val payload = try {
      aesGcmDecrypt(key, B64.decode(header.nonce), aad, ciphertext)
    } catch (error: Exception) {
      throw ProtocolException("decryption failed")
    }

    if (expectedSha256 != null && !expectedSha256.equals(sha256Hex(payload), ignoreCase = true)) {
      throw ProtocolException("payload hash mismatch")
    }

    val manifestLength = readInt(payload, 0)
    if (manifestLength <= 0 || manifestLength > 65536 || payload.size < 4 + manifestLength) {
      throw ProtocolException("invalid manifest length")
    }

    val manifest = try {
      JSONObject(String(payload, 4, manifestLength, Charsets.UTF_8))
    } catch (error: Exception) {
      throw ProtocolException("manifest is not JSON")
    }
    if (manifest.optInt("v", 0) != 1) throw ProtocolException("unsupported manifest")

    val media = payload.copyOfRange(4 + manifestLength, payload.size)
    val rawItems = manifest.getJSONArray("items")
    val items = ArrayList<Item>(rawItems.length())

    for (index in 0 until rawItems.length()) {
      val raw = rawItems.getJSONObject(index)
      when (raw.getString("type")) {
        "text" -> items.add(Item.Text(raw.optString("text")))
        "image", "audio" -> {
          val offset = raw.getInt("offset")
          val length = raw.getInt("length")
          if (offset < 0 || length < 0 || offset + length > media.size) {
            throw ProtocolException("item range exceeds payload")
          }
          val bytes = media.copyOfRange(offset, offset + length)
          val digest = sha256Hex(bytes)
          if (!digest.equals(raw.optString("sha256"), ignoreCase = true)) {
            throw ProtocolException("item hash mismatch")
          }
          if (raw.getString("type") == "image") {
            items.add(
              Item.Image(
                bytes = bytes,
                mime = raw.optString("mime", "image/webp"),
                width = raw.optInt("width"),
                height = raw.optInt("height"),
                sha256 = digest,
              ),
            )
          } else {
            items.add(
              Item.Audio(
                bytes = bytes,
                mime = raw.optString("mime", "audio/mp4"),
                durationMs = raw.optLong("durationMs"),
                sha256 = digest,
                gainMillibel = raw.optInt("gainMillibel"),
              ),
            )
          }
        }
        else -> throw ProtocolException("unknown item type")
      }
    }

    return Opened(
      header = header,
      fromDeviceId = header.from,
      fromName = manifest.optString("from_name"),
      items = items,
    )
  }

  fun buildAad(header: Header): ByteArray = listOf(
    AAD_PREFIX,
    header.id,
    header.to,
    header.from,
    header.sent.toString(),
    header.seq.toString(),
    header.urgency,
    header.eph,
    header.nonce,
  ).joinToString("|").toByteArray()

  /** Text reading time at 80 wpm, clamped to 3–60 s, matching the phone. */
  fun readingTimeMs(text: String): Long {
    val words = text.trim().split(Regex("\\s+")).count { it.isNotEmpty() }
    val ms = (words / 80.0 * 60_000).toLong()
    return ms.coerceIn(3_000, 60_000)
  }

  // ------------------------------------------------------------------ plumbing

  fun ecdh(privateKey: PrivateKey, peerRaw: ByteArray): ByteArray {
    val agreement = KeyAgreement.getInstance("ECDH")
    agreement.init(privateKey)
    agreement.doPhase(Identity.publicKey(peerRaw), true)
    return agreement.generateSecret()
  }

  fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
    // RFC 5869: a missing salt is HashLen zero bytes. HMAC pads a key with zeros to
    // the block size, so empty and 32 zero bytes are equivalent — but the JCA
    // rejects an empty HMAC key, so substitute.
    val effectiveSalt = if (salt.isEmpty()) ByteArray(32) else salt
    val prk = hmac(effectiveSalt, ikm)
    val out = ByteArray(length)
    var previous = ByteArray(0)
    var offset = 0
    var counter = 1
    while (offset < length) {
      val mac = Mac.getInstance("HmacSHA256")
      mac.init(SecretKeySpec(prk, "HmacSHA256"))
      mac.update(previous)
      mac.update(info)
      mac.update(counter.toByte())
      previous = mac.doFinal()
      val take = minOf(previous.size, length - offset)
      System.arraycopy(previous, 0, out, offset, take)
      offset += take
      counter += 1
    }
    return out
  }

  fun hmac(key: ByteArray, data: ByteArray): ByteArray {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(key, "HmacSHA256"))
    return mac.doFinal(data)
  }

  fun aesGcmDecrypt(key: ByteArray, iv: ByteArray, aad: ByteArray, ciphertext: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
    cipher.updateAAD(aad)
    return cipher.doFinal(ciphertext)
  }

  fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

  fun sha256Hex(data: ByteArray): String = sha256(data).joinToString("") { "%02x".format(it) }

  fun timingSafeEqual(a: ByteArray, b: ByteArray): Boolean {
    if (a.size != b.size) return false
    var diff = 0
    for (index in a.indices) diff = diff or (a[index].toInt() xor b[index].toInt())
    return diff == 0
  }

  private fun readInt(bytes: ByteArray, offset: Int): Int =
    ((bytes[offset].toInt() and 0xff) shl 24) or
      ((bytes[offset + 1].toInt() and 0xff) shl 16) or
      ((bytes[offset + 2].toInt() and 0xff) shl 8) or
      (bytes[offset + 3].toInt() and 0xff)

  /** Import a JWK private key, used by the vector test and by key restore. */
  fun identityFromJwk(jwk: JSONObject): Identity {
    val d = B64.decode(jwk.getString("d"))
    val parameters = AlgorithmParameters.getInstance("EC").run {
      init(ECGenParameterSpec("secp256r1"))
      getParameterSpec(ECParameterSpec::class.java)
    }
    val privateKey = KeyFactory.getInstance("EC")
      .generatePrivate(ECPrivateKeySpec(BigInteger(1, d), parameters))
    val publicRaw = B64.decode(jwk.getString("x")) + B64.decode(jwk.getString("y"))
    return Identity(privateKey, byteArrayOf(0x04) + publicRaw)
  }
}

object B64 {
  private val encoder = Base64.getUrlEncoder().withoutPadding()
  private val decoder = Base64.getUrlDecoder()

  fun encode(bytes: ByteArray): String = encoder.encodeToString(bytes)

  fun decode(value: String): ByteArray {
    val padded = when (value.length % 4) {
      2 -> "$value=="
      3 -> "$value="
      else -> value
    }
    return decoder.decode(padded)
  }
}