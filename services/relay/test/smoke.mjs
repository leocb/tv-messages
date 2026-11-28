/**
 * End-to-end smoke test against `wrangler dev`.
 *
 *   npm run db:local      # once
 *   npm run dev           # in another shell
 *   node test/smoke.mjs
 *
 * Exercises pairing, frame upload with resume, commit, inbox, ranged download,
 * ack progression, ciphertext release and unpair.
 */
import assert from 'node:assert/strict'

const BASE = process.env.RELAY_URL ?? 'http://127.0.0.1:8787'

const enc = new TextEncoder()
const sha256Hex = async (value) =>
  Buffer.from(await crypto.subtle.digest('SHA-256', enc.encode(value))).toString('hex')
const newToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
const pubkey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')

let checks = 0
function ok(label) {
  checks += 1
  console.log(`  ok  ${label}`)
}

async function call(method, path, { token, body, headers = {} } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body),
  })
  const isJson = (response.headers.get('content-type') ?? '').includes('application/json')
  const payload = isJson ? await response.json() : await response.arrayBuffer()
  return { status: response.status, body: payload, headers: response.headers }
}

async function main() {
  const tvId = crypto.randomUUID()
  const tvToken = newToken()
  const phoneId = crypto.randomUUID()
  const phoneToken = newToken()

  console.log(`relay: ${BASE}`)

  const health = await call('GET', '/v1/health')
  assert.equal(health.status, 200)
  ok('health')

  const opened = await call('POST', '/v1/pair/room', {
    body: {
      tv_id: tvId,
      name: 'Living room',
      pub_key: pubkey(),
      token_hash: await sha256Hex(tvToken),
    },
  })
  assert.equal(opened.status, 201, JSON.stringify(opened.body))
  const room = opened.body.room
  assert.ok(room)
  ok('tv registers and opens a pairing room')

  const waiting = await call('GET', `/v1/pair/room/${room}`)
  assert.equal(waiting.body.status, 'waiting')
  ok('room starts waiting')

  const joined = await call('POST', `/v1/pair/room/${room}/join`, {
    body: {
      id: phoneId,
      name: 'Phone',
      pub_key: pubkey(),
      token_hash: await sha256Hex(phoneToken),
    },
  })
  assert.equal(joined.status, 200)

  const confirmed = await call('POST', `/v1/pair/room/${room}/confirm`, { body: { id: phoneId } })
  assert.equal(confirmed.body.status, 'confirmed')
  ok('phone joins and confirms the code')

  const approved = await call('POST', `/v1/pair/room/${room}/approve`, { token: tvToken })
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  assert.equal(approved.body.device_id, phoneId)
  ok('tv approves with the remote')

  const devices = await call('GET', '/v1/devices', { token: tvToken })
  assert.equal(devices.body.devices.length, 1)
  ok('paired device is listed')

  const messageId = crypto.randomUUID()
  const frame = crypto.getRandomValues(new Uint8Array(2048))

  const upload = await call('PUT', `/v1/msg/${messageId}/frame/0`, { token: phoneToken, body: frame })
  assert.equal(upload.status, 204)
  ok('frame uploads')

  const rejected = await call('POST', `/v1/msg/${messageId}/commit`, {
    token: phoneToken,
    body: { urgency: 'interrupt', frames: 2, sha256: 'a'.repeat(64) },
  })
  assert.equal(rejected.status, 409, 'commit must refuse a message with a missing frame')
  ok('commit refuses missing frames')

  const committed = await call('POST', `/v1/msg/${messageId}/commit`, {
    token: phoneToken,
    body: { urgency: 'interrupt', frames: 1, sha256: 'b'.repeat(64) },
  })
  assert.equal(committed.status, 201, JSON.stringify(committed.body))
  assert.equal(committed.body.byte_size, 2048)
  assert.equal(committed.body.stage, 'stored')
  ok('commit records the message')

  const duplicate = await call('POST', `/v1/msg/${messageId}/commit`, {
    token: phoneToken,
    body: { urgency: 'normal', frames: 1, sha256: 'b'.repeat(64) },
  })
  assert.equal(duplicate.status, 409)
  ok('commit is not idempotent-twice')

  const inbox = await call('GET', '/v1/inbox', { token: tvToken })
  assert.equal(inbox.body.messages.length, 1)
  assert.equal(inbox.body.messages[0].id, messageId)
  assert.equal(inbox.body.messages[0].urgency, 'interrupt')
  assert.equal(inbox.body.messages[0].from_name, 'Phone')
  ok('tv inbox lists the message')

  const downloaded = await call('GET', `/v1/msg/${messageId}/frame/0`, { token: tvToken })
  assert.equal(downloaded.status, 200)
  assert.deepEqual(new Uint8Array(downloaded.body), frame)
  ok('frame round-trips byte for byte')

  const partial = await call('GET', `/v1/msg/${messageId}/frame/0`, {
    token: tvToken,
    headers: { range: 'bytes=0-9' },
  })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-range'), 'bytes 0-9/2048')
  assert.deepEqual(new Uint8Array(partial.body), frame.slice(0, 10))
  ok('ranged download resumes')

  const early = await call('POST', `/v1/msg/${messageId}/ack`, { token: tvToken, body: { stage: 'displayed' } })
  assert.equal(early.body.stage, 'displayed')
  ok('ack advances the stage')

  const regression = await call('POST', `/v1/msg/${messageId}/ack`, { token: tvToken, body: { stage: 'fetched' } })
  assert.equal(regression.body.stage, 'displayed', 'acks must not move backwards')
  ok('acks never regress')

  const outbox = await call('GET', '/v1/outbox', { token: phoneToken })
  assert.equal(outbox.body.messages[0].stage, 'displayed')
  ok('sender sees the delivery stage')

  const played = await call('POST', `/v1/msg/${messageId}/ack`, { token: tvToken, body: { stage: 'played' } })
  assert.equal(played.body.stage, 'played')

  const gone = await call('GET', `/v1/msg/${messageId}/frame/0`, { token: tvToken })
  assert.equal(gone.status, 404)
  ok('terminal ack releases the ciphertext')

  const anon = await call('GET', '/v1/inbox')
  assert.equal(anon.status, 401)
  ok('inbox requires a token')

  const phoneReadsInbox = await call('GET', '/v1/inbox', { token: phoneToken })
  assert.equal(phoneReadsInbox.status, 403)
  ok('a phone cannot read the inbox')

  const unpaired = await call('DELETE', `/v1/devices/${phoneId}`, { token: tvToken })
  assert.equal(unpaired.status, 204)

  const revoked = await call('GET', '/v1/outbox', { token: phoneToken })
  assert.equal(revoked.status, 401)
  ok('unpairing revokes the token')

  console.log(`\n${checks} checks passed`)
}

main().catch((error) => {
  console.error(`\nfailed: ${error.message}`)
  process.exit(1)
})