# TV Messages — Plan (v2, relay-only)

Send text, image and audio messages from a phone PWA to an Android TV, end-to-end
encrypted, and have them take over the screen.

Status: design. Nothing built yet.

**v2 change:** P2P dropped. There is no WebRTC, no ICE/STUN/TURN, no DTLS, no
NAT traversal, no signaling. The relay is the only transport and it only ever
holds ciphertext. This makes remote sending, offline senders and large-media
resume all trivial, and costs one server plus FCM latency.

## Decisions (locked)

| Question | Answer |
|---|---|
| Receiver | TCL Google TV, Wi-Fi |
| Waking the TV | LAN helper — measured: this TV is unreachable in standby, so only IR/CEC can wake it |
| Transport | Relay only — ciphertext in, ciphertext out |
| Sending from away from home | Yes, natively (nothing special anymore) |
| Interrupt behavior | Every message interrupts; no quiet path |
| Hosting | Cloudflare — PWA live at `msg.leobottaro.com` |

## Non-goals

- Group chats, replies, typing indicators.
- Video messages.
- Desktop/tablet sender apps.
- Multi-household federation.
- Server-less operation. With P2P gone, the relay is mandatory.

## Architecture

```
  Phone PWA ──PUT frames (ciphertext)──►┌──────────────────────────────┐
                                        │ Relay — Cloudflare Worker     │
  Phone PWA ◄──GET outbox (receipts)────│  · R2   encrypted frames     │
                                        │  · D1   metadata + acks      │
  TV app   ◄──FCM doorbell──────────────│  · KV   FCM OAuth token      │
                                        │  · no Durable Object in v1   │
  TV app   ──GET inbox + frames────────►│                              │
  TV app   ──POST acks─────────────────►└──────────────────────────────┘
```

One transport, three hops:

1. The sender encrypts locally, `PUT`s each 1 MB frame (streamed straight into R2,
   never buffered by the Worker), then commits the metadata.
2. The Worker inserts the row and rings FCM with a metadata-only payload
   (`{id, tv, urgency, size}`). There is no live socket in v1, so an awake TV
   learns about the message from the doorbell or its next inbox poll.
3. The TV fetches, verifies, decrypts, renders, then acks. `played` releases the
   ciphertext; the 7-day TTL is the backstop if the TV never comes back.

The sender never needs to stay online. Send-and-forget is now correct behavior,
which removes the entire retry/backoff dance from the phone.

## Trust model

The relay is trusted for **availability** and sees **metadata** (who sent, when,
how big, how many). It is not trusted for **confidentiality or authenticity**:

- Message bodies are XChaCha20-Poly1305 ciphertext; media frames are separately
  AEAD'd. The relay has no key material, ever.
- The QR pins the TV's Ed25519 key, and every envelope is signed by the sender's
  paired key. A hostile relay cannot forge, alter or reorder content — it can
  only drop, delay, or observe timing and size.
- Mitigate size leakage by padding payloads to 4 KB buckets.

This is a weaker guarantee than P2P: a subpoena or breach now yields the ciphertext
and the contact graph. Write that in the threat model rather than hand-waving it.

## Crypto

No custom primitives. libsodium on both sides (`libsodium-wrappers` /
`lazysodium-android`).

- **Identity, long-term:** Ed25519 per device, created at first run.
- **Key agreement:** X25519. Per message, an ephemeral sender key against the
  recipient's static key (ephemeral-static ECDH). No prekey bundle, no ratchet —
  the recipient is often offline by definition, so a ratchet would add surface
  for nothing. Each message is independently decryptable.
- **KDF:** HKDF-SHA256(shared, salt = random 32 B, info = `tvmsg/v1/msg`).
- **AEAD:** XChaCha20-Poly1305, 24 B random nonce per message.
- **Auth:** sender signs the canonical envelope with Ed25519. The TV verifies
  against the paired device record and drops unpaired senders silently.
- **Replay:** monotonic counter per (device, TV) plus a `msg_id` dedupe table on
  the TV, so a replayed blob is ignored.
- **Frames:** each 1 MB frame is separately AEAD'd, nonce derived from the message
  nonce + frame index, AAD = frame header. Truncation, reordering and splicing
  fail closed. The last frame carries the SHA-256 of the whole payload, so a
  partially uploaded message can never render.
- **Padding:** plaintext padded to a 4 KB bucket before encryption.

Keys at rest: Android Keystore-wrapped on the TV; IndexedDB on the phone (not
hardware-backed — an honest limitation of a PWA).

## Message envelope

Encrypted as a whole. Cleartext is limited to `v`, `id`, `to` and a padded size.

```jsonc
{
  "v": 1,
  "id": "uuid",
  "to": "<tv device id>",
  "from": "<phone device id>",
  "sent_at": 1732740000000,
  "urgency": "normal" | "interrupt",
  "seq": 42,
  "items": [
    { "type": "text",  "text": "Dinner at 7" },
    { "type": "image", "mime": "image/webp", "w": 1920, "h": 1080,
      "frames": 1, "bytes": 412331, "sha256": "..." },
    { "type": "audio", "mime": "audio/mp4", "duration_ms": 8400,
      "frames": 1, "bytes": 91002, "sha256": "..." }
  ]
}
```

Items render in order. A message is committed to history only after every frame
verifies and the payload hash matches.

## Relay (Cloudflare, built)

`services/relay` — Worker + D1 + R2 + KV, no Durable Object. Hono for routing, no
other runtime dependency. `services/relay/README.md` is the authoritative API
reference and deploy guide.

| Piece | Holds |
|---|---|
| R2 `BLOB` | ciphertext frames, key `{tv_id}/{message_id}/{frame}` |
| D1 `DB` | devices, messages (metadata + stage), pairing rooms |
| KV `CACHE` | FCM OAuth access token only (~55 min TTL) |
| Cron | daily delete of expired rows and their objects |

```
PUT    /v1/msg/{id}/frame/{n}   phone: one ciphertext frame, streamed to R2
POST   /v1/msg/{id}/commit      phone: verify all frames exist, then publish
GET    /v1/inbox                TV:    unplayed messages, oldest first
GET    /v1/msg/{id}/frame/{n}   TV:    download, honours Range
POST   /v1/msg/{id}/ack         TV:    fetched | displayed | played
GET    /v1/outbox?since=        phone: delivery stages
DELETE /v1/msg/{id}             phone: cancel
```

Bearer tokens are generated **client-side**; the relay stores only their SHA-256,
so neither a database leak nor the transport exposes a usable token. Acks are
monotonic and idempotent, so the TV can retry them freely.

Limits: 1 MiB per frame, 15 MiB per message, 64 frames, 7-day TTL. `played` is
terminal and deletes the objects; deleting on `fetched` would lose a message if
the TV dies mid-decode. A per-device quota is the one gap left open — see the
relay README's "Known gaps".

Verified locally: `node test/smoke.mjs` runs 20 end-to-end checks against
`wrangler dev` (pairing, resumable upload, commit refusal on a missing frame,
ranged download, ack monotonicity, ciphertext release, unpair revocation).

## Pairing

1. TV (first run) generates identity keys and shows a QR:
   `tvmsg://pair?v=1&id=…&pk=…&xk=…&room=…&relay=…`
2. TV opens a WebSocket on `room` while the pairing screen is up.
3. Phone scans, generates its keys, posts its device record to the room.
4. TV displays a 6-digit code derived from the transcript hash. Phone confirms the
   code, then the **remote** confirms on the TV.
5. Relay issues mailbox tokens to both; both store the device record.
6. QR expires after 2 minutes. Unpairing from TV settings revokes the token.

The double confirm (code + remote) is what stops a photographed QR from pairing
an attacker's phone. Paired devices are listed in TV settings with name and last
seen.

## TV app

Kotlin, Compose for TV, Media3/ExoPlayer, Room, Coil. Single activity plus a
foreground playback service.

- **Connection:** FCM high-priority data message when asleep; WebSocket while
  awake. No persistent socket in standby — that is what burns the battery and
  gets killed.
- **Takeover:** `startActivity` into the player. Background activity starts are
  restricted on Android 10+, so the ladder is: full-screen-intent notification →
  `SYSTEM_ALERT_WINDOW` appop (granted via adb) → device owner. Record which rung
  is active in settings.
- **Session end:** only Home Assistant knows whether the set was asleep, so the
  launch carries it (`tvmsg://open?woke=1`). A woken session powers the panel off
  again one minute after the queue drains, unless the remote is touched; a
  takeover over a TV that was already on holds transient audio focus behind a
  translucent window (so the previous app is paused, never stopped), then
  releases focus and closes so that app resumes from the exact spot.
- **Playback queue:** one item at a time, crossfading, with a progress bar.

| Item | Duration |
|---|---|
| Text | `words / 80 WPM` (750 ms per word), clamped to 3–60 s |
| Image | 15 s |
| Audio | until completion, then a 700 ms gap |

- **Audio:** automatic, with an audio-focus request so the underlying app goes
  quiet. Media keys and D-pad: OK = pause/resume, right = next, back = dismiss.
- **Interrupt policy:** every message takes the screen immediately. There is no
  quiet path and no banner; the urgency field stays in the protocol for later.
- **History:** reverse-chronological, text snippet, image thumbnail, audio
  duration. Per-message or bulk clear; auto-purge after 30 days *and* a 500 MB
  LRU cap. Media in app-private storage, encrypted at rest with a Keystore key.
- **Offline resilience:** fetch to a temp file, verify, then commit. Interrupted
  downloads resume by frame index.

## Phone PWA

React + Vite + TypeScript, installable, HTTPS-only (camera and `getUserMedia`
require it).

- Pairing: QR scan (BarcodeDetector, jsQR fallback) plus manual code entry.
- Composer: text, camera/gallery image (downscaled to 1920 px WebP before
  encrypting), hold-to-record audio with waveform, cancel/re-record, 5 min cap.
  Urgency toggle beside send.
- Outbox: messages leave the phone once uploaded. States are
  `uploading → stored → displayed → played`, with a resend option for anything
  stuck unuploaded.
- Send-only otherwise, plus a paired-devices view. Polls `/v1/outbox` while open;
  no push needed on the phone.

## Wake path — solved

| TV state | Network | Result |
|---|---|---|
| Awake | 6466/6467, 8009, 5555 open | everything works |
| Standby, connected standby **off** | closes ~10 s after sleep, brief windows only | not wakeable from the LAN |
| Standby, connected standby **on** | 6466/6467 and 8009 stay open | **wake works** |

The switch is TCL's "Screenless service" / connected standby
(`tcl_sys_network_standby_enabled=1`). With it on, the set stays reachable while
the panel and Android are asleep — the same channel the Google Home app uses.
`remote.turn_on` with `activity: tvmsg://open?woke=1` powers it up and opens the
app in one call.

Verified end to end with no manual step: message sent while
`mWakefulness=Asleep` → n8n poll → HA webhook → TV awake, app in front, inbox
drained.

Design:

- **Transport:** HA's **Android TV Remote** integration. ADB is development only.
- **Launch:** deep link `tvmsg://open`. Package-name launches are unreliable after
  the Play Store change the HA docs warn about.
- **Trigger:** n8n polls `/v1/inbox` every 15 s (the whole `leocb.net` zone is
  LAN-only, so a relay webhook cannot reach it) and calls the HA webhook.
- **Retries:** the automation repeats wake+open while the TV is not `on`, so a
  device that is slow to come back still lands.
- **Fallback:** `tools/tv-helper.mjs` for a non-HA box (ADB, awake-only).

## Repo layout

```
apps/tv/            Gradle project
apps/pwa/           Vite + React
packages/protocol/  envelope spec, TS types, Kotlin types, shared test vectors
services/relay/     Cloudflare Worker (D1 + R2 + KV) — built, 20 smoke checks
docs/               threat-model.md, protocol.md, wake-notes.md
```

## Hosting

`leobottaro.com` is already on Cloudflare, so `custom_domain = true` in each
`wrangler.toml` provisions the DNS record and certificate on deploy. Nothing is
clicked in the dashboard.

| Host | Serves | State |
|---|---|---|
| `msg.leobottaro.com` | PWA shell — static assets only, no compute | **live** |
| `relay.msg.leobottaro.com` | Relay API | staged, not deployed |

The PWA is an assets-only Worker (`apps/pwa/wrangler.toml`): hashed bundles cached
for a year, `sw.js` and `index.html` revalidated, SPA fallback for unknown paths.
Its relay URL is a build-time input (`VITE_RELAY_URL`), left unset until the relay
exists so the shell reports the truth instead of failing silently.

**The relay is deliberately not public yet.** It has TOFU registration and 15 MB
uploads with no per-device quota or rate limit, which is a billable abuse surface
on a public hostname. Ship the quota and limits (P4) or front it with a
registration secret first; deploying it is then one command.

## Phases

- **P0 — Protocol.** `docs/protocol.md` plus cross-language crypto test vectors.
  TS encrypt → Kotlin decrypt and back, before any UI exists.
- **P1 — Pairing + text.** QR, code, remote confirm, frame upload, TV fetch,
  single text message full-screen. No media, no history. The relay side is done
  and the PWA deploy target is live, so P1 is UI plus the crypto vector.
- **P2 — Media + queue + history.** Frame upload/resume on the client side,
  playback timing table, Room history, purge.
- **P3 — Wake.** FCM doorbell wiring in the TV app, takeover ladder, LAN helper.
  Validate on the real TV before building this UI. Optional Durable Object
  WebSocket for awake TVs at the same time.
- **P4 — Guardrails.** Receipts, quiet hours, urgency, multi-phone, unpair,
  per-device quota, rate limits, accessibility (TTS read-aloud, large text).

## Risks, ranked

1. **Standby kills the network on this TV (measured).** No ping, no ADB, no Cast.
   Auto-wake is impossible without IR or CEC hardware. The app queues and shows on
   next launch; the phone says "Queued" rather than pretending.
2. **No push transport yet.** Without FCM the TV polls while visible, so a message
   sent while the TV is on and showing something else needs the LAN helper.
3. **Background activity launch.** May require the adb appop or device owner.
   Degrade to a notification the user opens.
4. **The relay is a single point of failure.** Cloudflare has kept the cost near
   zero (R2 egress is free, 10 GB storage free, Workers paid plan $5/mo), but a
   platform incident means no delivery. The API is plain HTTP + object storage, so
   a port to Fly/R2-on-S3 is mechanical; only a future Durable Object would not
   port.
5. **Metadata exposure.** The relay's ciphertext plus contact graph is more than
   P2P would have leaked. Pad sizes, keep logs minimal, pick a jurisdiction you
   are comfortable with.
6. **iOS PWA.** No background sync; camera permission resets; recording yields
   `audio/mp4`. Test on a real iPhone, not just desktop Chrome.
7. **Abuse.** An always-on, wake-the-TV, E2E messenger is the shape of
   stalkerware. Keep remote-confirmed pairing, a visible device list, and an
   on-screen indicator when items are queued.

## Open questions

- Which rung of the takeover ladder is acceptable on this TV?
- Is the helper a Pi, the router, or an existing Home Assistant?
- Does history need to survive an app reinstall?
- Is a per-device upload quota needed before this leaves the house, or is the
  7-day TTL enough? (the relay README lists it as the main open gap)