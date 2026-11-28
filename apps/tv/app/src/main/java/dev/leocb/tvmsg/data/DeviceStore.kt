package dev.leocb.tvmsg.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import dev.leocb.tvmsg.proto.Protocol
import org.json.JSONArray
import org.json.JSONObject
import dev.leocb.tvmsg.proto.B64
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Identity plus pairing state. The private key is a PKCS#8 blob encrypted with a
 * key that never leaves the Android Keystore, so a backup of the prefs file is
 * useless without the device.
 */
class DeviceStore(context: Context) {
  private val prefs = context.getSharedPreferences("device", Context.MODE_PRIVATE)

  data class Peer(
    val deviceId: String,
    val name: String,
    val authKey: String,
    var lastSeq: Long,
  )

  /** The TV's own identity and relay credential. Created once, never rotated by pairing. */
  data class DeviceIdentity(val id: String, val token: String)

  data class Pairing(
    val deviceId: String,
    val token: String,
    val name: String,
    val relay: String,
    val peers: MutableList<Peer>,
    val pairedAt: Long,
  )

  val identity: Protocol.Identity by lazy { loadOrCreateIdentity() }

  /**
   * Stable across re-pairings. Older installs adopt whatever their current
   * pairing already used, so upgrading does not change the relay identity.
   */
  val deviceIdentity: DeviceIdentity by lazy { loadOrCreateDeviceIdentity() }

  /**
   * Credential for a doorbell (n8n/HA). It can only ask how many messages are
   * pending; the relay refuses everything else with it.
   */
  val notifyToken: String by lazy {
    prefs.getString(KEY_NOTIFY_TOKEN, null) ?: run {
      val token = B64.encode(ByteArray(32).also { SecureRandom().nextBytes(it) })
      prefs.edit().putString(KEY_NOTIFY_TOKEN, token).apply()
      token
    }
  }

  var pairing: Pairing?
    get() = prefs.getString(KEY_PAIRING, null)?.let { decodePairing(JSONObject(it)) }
    set(value) {
      if (value == null) prefs.edit().remove(KEY_PAIRING).apply()
      else prefs.edit().putString(KEY_PAIRING, encodePairing(value).toString()).apply()
    }

  fun updateLastSeq(peer: Peer, seq: Long) {
    val current = pairing ?: return
    current.peers.firstOrNull { it.deviceId == peer.deviceId }?.lastSeq = seq
    pairing = current
  }

  fun renameOrCreate(name: String) {
    val current = pairing ?: return
    pairing = current.copy(name = name)
  }

  fun removePeer(deviceId: String) {
    val current = pairing ?: return
    current.peers.removeAll { it.deviceId == deviceId }
    pairing = current
  }

  private fun loadOrCreateDeviceIdentity(): DeviceIdentity {
    val pairing = prefs.getString(KEY_PAIRING, null)?.let {
      runCatching { decodePairing(JSONObject(it)) }.getOrNull()
    }

    val storedId = prefs.getString(KEY_DEVICE_ID, null)
    val storedToken = prefs.getString(KEY_DEVICE_TOKEN, null)
    if (storedId != null && storedToken != null) return DeviceIdentity(storedId, storedToken)

    val id = storedId ?: pairing?.deviceId ?: UUID.randomUUID().toString()
    val token = storedToken ?: pairing?.token
      ?: B64.encode(ByteArray(32).also { SecureRandom().nextBytes(it) })

    prefs.edit().putString(KEY_DEVICE_ID, id).putString(KEY_DEVICE_TOKEN, token).apply()
    return DeviceIdentity(id, token)
  }

  private fun loadOrCreateIdentity(): Protocol.Identity {
    val stored = prefs.getString(KEY_IDENTITY, null)
    if (stored != null) {
      return try {
        Protocol.Identity.fromPkcs8(Vault.decrypt(stored))
      } catch (error: Exception) {
        // A Keystore reset (factory reset, key invalidation) makes the old key
        // unreadable; mint a new one and force pairing again rather than crash.
        prefs.edit().remove(KEY_PAIRING).apply()
        newIdentity()
      }
    }
    return newIdentity()
  }

  private fun newIdentity(): Protocol.Identity {
    val identity = Protocol.Identity.generate()
    prefs.edit().putString(KEY_IDENTITY, Vault.encrypt(identity.privatePkcs8())).apply()
    return identity
  }

  private fun encodePairing(pairing: Pairing): JSONObject {
    val peers = JSONArray()
    for (peer in pairing.peers) {
      peers.put(
        JSONObject()
          .put("deviceId", peer.deviceId)
          .put("name", peer.name)
          .put("authKey", peer.authKey)
          .put("lastSeq", peer.lastSeq),
      )
    }
    return JSONObject()
      .put("deviceId", pairing.deviceId)
      .put("token", pairing.token)
      .put("name", pairing.name)
      .put("relay", pairing.relay)
      .put("pairedAt", pairing.pairedAt)
      .put("peers", peers)
  }

  private fun decodePairing(json: JSONObject): Pairing {
    val peers = mutableListOf<Peer>()
    val array = json.optJSONArray("peers") ?: JSONArray()
    for (index in 0 until array.length()) {
      val peer = array.getJSONObject(index)
      peers.add(
        Peer(
          deviceId = peer.getString("deviceId"),
          name = peer.optString("name", "Phone"),
          authKey = peer.getString("authKey"),
          lastSeq = peer.optLong("lastSeq", 0),
        ),
      )
    }
    return Pairing(
      deviceId = json.getString("deviceId"),
      token = json.getString("token"),
      name = json.optString("name", "TV"),
      relay = json.getString("relay"),
      peers = peers,
      pairedAt = json.optLong("pairedAt", 0),
    )
  }

  companion object {
    private const val KEY_IDENTITY = "identity"
    private const val KEY_PAIRING = "pairing"
    private const val KEY_DEVICE_ID = "tv_id"
    private const val KEY_DEVICE_TOKEN = "tv_token"
    private const val KEY_NOTIFY_TOKEN = "notify_token"
  }
}

/** AES-GCM with a non-exportable Keystore key. */
object Vault {
  private const val ALIAS = "tvmsg-vault"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"

  fun encrypt(plain: ByteArray): String {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val iv = cipher.iv
    val encrypted = cipher.doFinal(plain)
    return Base64.encodeToString(iv + encrypted, Base64.NO_WRAP)
  }

  fun decrypt(value: String): ByteArray {
    val combined = Base64.decode(value, Base64.NO_WRAP)
    val iv = combined.copyOfRange(0, 12)
    val body = combined.copyOfRange(12, combined.size)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
    return cipher.doFinal(body)
  }

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }
}