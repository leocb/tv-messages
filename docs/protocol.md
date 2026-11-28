# Protocol v1

The wire format both clients implement. Byte layouts here are normative; the
TypeScript and Kotlin implementations must produce identical output for the same
inputs, and `packages/protocol/test/vectors.json` is the proof.

## Why these primitives

Everything here is available in a browser's WebCrypto **and** in the Android JCA,
with no third-party crypto library on either side:

| Job | Primitive | Web | Android |
|---|---|---|---|
| Key agreement | ECDH, NIST P-256 | `ECDH` | `KeyAgreement("ECDH")` |
| Key derivation | HKDF-SHA256 (RFC 5869) | `HKDF` | manual over `Mac` |
| Authenticated encryption | AES-256-GCM | `AES-GCM` | `Cipher("AES/GCM/NoPadding")` |
| Message authentication | HMAC-SHA256 | `HMAC` | `Mac("HmacSHA256")` |
| Digests | SHA-256 | `SHA-256` | `MessageDigest` |

No libsodium, no BouncyCastle, no JNI. One code path on both platforms, and the
relay is still unable to read or forge anything.

## Encoding

- All binary values on the wire are **base64url without padding** (`-_`, no `=`).
- Public keys are **uncompressed P-256 points**: 65 bytes, `0x04 || X(32) || Y(32)`.
  On Android, `ECPublicKey.getEncoded()` is X.509/SPKI; strip the 26-byte DER
  prefix (`3059301306072a8648ce3d020106082a8648ce3d030107034200`) to get the point,
  and prepend it to import. Never send SPKI over the wire.
- Integers in byte layouts are **big-endian unsigned**.

## Device identity

Each device generates one P-256 keypair on first run.

- The public key goes to the relay at registration and is what the TV pins.
- The private key is a PKCS#8 blob encrypted at rest: IndexedDB (web, documented
  limitation), Keystore-wrapped AES-GCM (Android).
- Keys never leave the device.

## Pairing

The relay transports public keys only. Both sides can compute the confirmation
code independently, so the code proves the relay did not substitute a key.

```
transcript = "tvmsg/pair/v1|" + tv_id + "|" + tv_pub + "|" + phone_id + "|" + phone_pub + "|" + room
code        = SHA-256(transcript)[0..4] read as u32be, mod 1_000_000, zero-padded to 6
authKey     = HKDF-SHA256(ikm = ECDH(myPriv, peerPub), salt = empty, info = "tvmsg/auth/v1")[:32]
```

`authKey` is symmetric and identical on both sides: `ECDH(phonePriv, tvPub) ==
ECDH(tvPriv, phonePub)`. It authenticates every message from that phone, and is
the only per-pair secret.

Flow: TV shows QR (id, pub, room) → phone posts its record to the room → both
compare the 6-digit code → TV approves with the remote. The code comparison is
what defeats a photographed or relayed QR.

## Message blob

The sender produces one encrypted blob and splits it into relay frames. Layout:

```
blob   = u32be(headerLen) || headerJSON || ciphertext
headerJSON = UTF-8 JSON, exact key order irrelevant, see below
ciphertext = AES-256-GCM(key, iv = nonce, aad = aad, plaintext = payload)
payload    = u32be(manifestLen) || manifestJSON || mediaBytes
```

### Header (cleartext, travels to the relay)

```jsonc
{
  "v": 1,
  "id": "uuid",          // message id, equals the relay id
  "to": "tv device id",
  "from": "phone device id",
  "sent": 1732740000000, // unix ms, integer
  "seq": 42,             // per (phone, tv) counter, integer, strictly increasing
  "urgency": "normal",   // or "interrupt"
  "eph": "b64u",         // ephemeral P-256 public key, 65 bytes
  "nonce": "b64u",       // 12 random bytes, also the AES-GCM IV
  "mac": "b64u"          // HMAC-SHA256 over (aad || ciphertext)
}
```

### Additional authenticated data

Built from the header fields by joining with `|`, in this exact order. It is
byte-stable across languages because every field is a string or an integer.

```
aad = UTF-8( "tvmsg/msg/v1|" + id + "|" + to + "|" + from + "|" + sent + "|"
             + seq + "|" + urgency + "|" + eph + "|" + nonce )
```

`mac` is computed over `aad || ciphertext` and is excluded from `aad`. This binds
the header to the ciphertext, so the relay cannot change the recipient, urgency or
sequence number, and cannot splice two messages.

### Keys

```
shared = ECDH(ephPriv, tvPub)                      // 32 bytes
key    = HKDF-SHA256(shared, salt = nonce, info = "tvmsg/msg/v1")[:32]
mac    = HMAC-SHA256(authKey, aad || ciphertext)
```

The key is fresh per message (forward secrecy against a later key compromise)
while the long-term P-256 key is only used for agreement. The mac uses the
pairing `authKey`, so the TV can attribute a message to a device before
decrypting, and rejects unpaired senders without touching the payload.

### Manifest

```jsonc
{
  "v": 1,
  "sent": 1732740000000,
  "from_name": "Leo",
  "items": [
    { "type": "text", "text": "Dinner at 7" },
    { "type": "image", "mime": "image/webp", "width": 1920, "height": 1080,
      "offset": 0, "length": 412331, "sha256": "hex64" },
    { "type": "audio", "mime": "audio/mp4", "duration_ms": 8400,
      "offset": 412331, "length": 91002, "sha256": "hex64" }
  ]
}
```

`offset` is relative to the start of `mediaBytes`; items appear in playback order.
A receiver must verify each item's `sha256` **and** the whole-payload SHA-256 the
sender committed to the relay (`plain_sha256`) before rendering anything. A
mismatch is a hard failure: delete, do not display partial content.

### Frame splitting

Frames are 1 MiB slices of `blob`, index 0..n-1, uploaded independently. The
receiver concatenates in index order. Reassembly must be all-or-nothing.

## Replay and ordering

- `seq` is per (phone, tv), starts at 1, strictly increases.
- The TV stores `lastSeq` per paired device and drops `seq <= lastSeq` **after**
  verifying the mac, so a replayed blob is rejected without an oracle.
- Message `id` is also deduped for 7 days; a retransmit of the same id is a no-op.

## Limits

| Item | Limit | Enforced by |
|---|---|---|
| Media per message | 15 MiB total | client + relay |
| Frame size | 1 MiB | relay |
| Frames | 64 | relay |
| Text item | 4000 characters | client |
| Audio item | 5 minutes | client |
| Image | downscaled to 1920 px longest edge before sealing | client |

## Test vectors

`packages/protocol/test/vectors.json` holds fixed inputs (identity keys, ephemeral
key, nonce, timestamp) and the expected `headerJSON`, `aad`, `ciphertext`,
`blob`, `sha256` and `pairCode`. Generated by
`node test/gen-vectors.ts`, asserted by `node test/run.ts` (TypeScript) and
`ProtocolVectorTest.kt` (Kotlin). A change to the byte layout must update all
three in the same commit.