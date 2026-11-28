/**
 * Protocol self-test. Asserts sealing/open round-trip and cross-checks the
 * committed vectors, so a change to the byte layout fails here before it reaches
 * the Kotlin side.
 *
 *   node test/run.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildAad,
  deriveAuthKey,
  openMessage,
  pairingCode,
  ProtocolError,
  sealMessage,
  splitFrames,
  unb64u,
  b64u,
} from '../src/index.ts'

const here = dirname(fileURLToPath(import.meta.url))
const vectors = JSON.parse(readFileSync(join(here, 'vectors.json'), 'utf8'))

let checks = 0
function ok(label) {
  checks += 1
  console.log(`  ok  ${label}`)
}

const tvPublic = unb64u(vectors.tv.publicKey)
const phonePublic = unb64u(vectors.phone.publicKey)
const identity = { publicKey: tvPublic, privateJwk: vectors.tv.privateJwk }

// --- pairing -------------------------------------------------------------

const phoneAuthKey = await deriveAuthKey(vectors.phone.privateJwk, tvPublic)
const tvAuthKey = await deriveAuthKey(vectors.tv.privateJwk, phonePublic)
assert.equal(b64u(phoneAuthKey), vectors.expected.authKey)
assert.equal(b64u(tvAuthKey), vectors.expected.authKey)
ok('ECDH pairing key is symmetric and matches the vector')

const code = await pairingCode({
  tvId: vectors.tv.id,
  tvPublic,
  phoneId: vectors.phone.id,
  phonePublic,
  room: vectors.room,
})
assert.equal(code, vectors.expected.pairCode)
ok(`pairing code is ${code} on both sides`)

// --- sealing -------------------------------------------------------------

const sealed = await sealMessage({
  authKey: phoneAuthKey,
  recipientPublic: tvPublic,
  seq: vectors.message.seq,
  id: vectors.message.id,
  toDeviceId: vectors.tv.id,
  fromDeviceId: vectors.phone.id,
  fromName: vectors.message.fromName,
  urgency: vectors.message.urgency,
  sentAt: vectors.message.sentAt,
  items: [
    { type: 'text', text: 'Dinner at 7. Bring the good bread.' },
    {
      type: 'image',
      mime: 'image/webp',
      bytes: unb64u(vectors.message.imageB64),
      width: 1920,
      height: 1080,
    },
    {
      type: 'audio',
      mime: 'audio/mp4',
      bytes: unb64u(vectors.message.audioB64),
      durationMs: 8400,
    },
  ],
  ephemeralJwk: vectors.message.ephemeralJwk,
  nonce: unb64u(vectors.message.nonce),
})

assert.equal(sealed.headerJson, vectors.expected.headerJson, 'header JSON must be byte-identical')
assert.equal(new TextDecoder().decode(buildAad(sealed.header)), vectors.expected.aad)
assert.equal(b64u(sealed.blob), vectors.expected.blob, 'blob must be byte-identical')
assert.equal(sealed.sha256, vectors.expected.payloadSha256)
assert.equal(sealed.frames, vectors.expected.frames)
ok('sealing reproduces the committed blob exactly')

// --- opening -------------------------------------------------------------

const candidates = [{ deviceId: vectors.phone.id, authKey: tvAuthKey, lastSeq: vectors.message.seq - 1 }]

const opened = await openMessage(unb64u(vectors.expected.blob), {
  identity,
  candidates,
  expectedPayloadSha256: vectors.expected.payloadSha256,
})

assert.equal(opened.fromDeviceId, vectors.phone.id)
assert.equal(opened.fromName, 'Leo')
assert.equal(opened.urgency, 'interrupt')
assert.equal(opened.seq, vectors.message.seq)
assert.equal(opened.items.length, 3)
assert.equal(opened.items[0].type, 'text')
assert.equal(opened.items[1].type, 'image')
assert.equal(opened.items[2].type, 'audio')
assert.equal(b64u(opened.items[1].bytes), vectors.message.imageB64)
ok('opening round-trips text, image and audio')

// --- failures ------------------------------------------------------------

await assert.rejects(
  openMessage(unb64u(vectors.expected.blob), {
    identity,
    candidates: [{ ...candidates[0], lastSeq: vectors.message.seq }],
    expectedPayloadSha256: vectors.expected.payloadSha256,
  }),
  (error) => error instanceof ProtocolError && error.code === 'replay',
)
ok('a replayed sequence is rejected before decryption')

await assert.rejects(
  openMessage(unb64u(vectors.expected.blob), {
    identity,
    candidates: [{ ...candidates[0], authKey: new Uint8Array(32) }],
    expectedPayloadSha256: vectors.expected.payloadSha256,
  }),
  (error) => error instanceof ProtocolError && error.code === 'unauthenticated',
)
ok('an unknown sender is rejected')

await assert.rejects(
  openMessage(unb64u(vectors.expected.blob), {
    identity,
    candidates,
    expectedPayloadSha256: 'f'.repeat(64),
  }),
  (error) => error instanceof ProtocolError && error.code === 'integrity',
)
ok('a payload hash mismatch is rejected')

const tampered = unb64u(vectors.expected.blob)
tampered[tampered.length - 1] ^= 0x01
await assert.rejects(
  openMessage(tampered, {
    identity,
    candidates,
    expectedPayloadSha256: vectors.expected.payloadSha256,
  }),
  (error) => error instanceof ProtocolError && error.code === 'unauthenticated',
)
ok('a flipped ciphertext byte fails the mac')

const truncated = unb64u(vectors.expected.blob).slice(0, 10)
await assert.rejects(
  openMessage(truncated, { identity, candidates, expectedPayloadSha256: '' }),
  (error) => error instanceof ProtocolError && error.code === 'bad-blob',
)
ok('a truncated blob is rejected')

// --- framing -------------------------------------------------------------

const frames = splitFrames(sealed.blob)
assert.equal(frames.length, sealed.frames)
const rejoined = new Uint8Array(frames.reduce((total, frame) => total + frame.length, 0))
let offset = 0
for (const frame of frames) {
  rejoined.set(frame, offset)
  offset += frame.length
}
assert.equal(b64u(rejoined), vectors.expected.blob)
ok(`blob splits into ${frames.length} frame(s) and rejoins byte for byte`)

console.log(`\n${checks} checks passed`)