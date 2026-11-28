#!/usr/bin/env node
/**
 * Headless TV receiver for development.
 *
 * Registers as a TV, prints a pairing code, approves the pairing, then polls the
 * inbox and decrypts messages exactly as the Android app must. Use it to prove
 * the phone, relay and protocol work together without hardware.
 *
 *   node tools/fake-tv.mjs --relay http://127.0.0.1:8787 --name "Living room" --once
 */
import { randomUUID } from 'node:crypto'
import {
  b64u,
  buildAad,
  deriveAuthKey,
  generateIdentity,
  openMessage,
  pairingCode,
  sha256Hex,
} from '../packages/protocol/src/index.ts'
import { buildPairPayload } from '../apps/pwa/src/lib/pair-payload.ts'

const args = process.argv.slice(2)
function flag(name, fallback) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const RELAY = (flag('relay', 'http://127.0.0.1:8787')).replace(/\/+$/, '')
const NAME = flag('name', 'Living room')
const ONCE = args.includes('--once')
const TIMEOUT_S = Number(flag('timeout', '180'))

const identity = await generateIdentity()
const tvId = randomUUID()
const token = b64u(crypto.getRandomValues(new Uint8Array(32)))
const log = (...parts) => console.log(...parts)

async function api(method, path, { auth = true, body, raw } = {}) {
  const headers = {}
  if (auth) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${RELAY}${path}`, {
    method,
    headers,
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${await response.text()}`)
  const type = response.headers.get('content-type') ?? ''
  return type.includes('json') ? response.json() : new Uint8Array(await response.arrayBuffer())
}

const started = Date.now()
const room = await api('POST', '/v1/pair/room', {
  auth: false,
  body: {
    tv_id: tvId,
    name: NAME,
    pub_key: b64u(identity.publicKey),
    token_hash: await sha256Hex(new TextEncoder().encode(token)),
  },
})

const payload = buildPairPayload({
  v: 1,
  tvId,
  tvPublic: b64u(identity.publicKey),
  room: room.room,
  relay: RELAY,
  tvName: NAME,
})

log(`room      ${room.room}`)
log(`tv_id     ${tvId}`)
log('')
log('pair this phone:')
log(payload)
log('')
log('waiting for a phone to join…')

let authKey = null
let paired = false
const lastSeq = new Map()

while (Date.now() - started < TIMEOUT_S * 1000) {
  if (!paired) {
    const status = await api('GET', `/v1/pair/room/${room.room}`, { auth: false })
    if (status.status === 'joined' || status.status === 'confirmed') {
      const code = await pairingCode({
        tvId,
        tvPublic: identity.publicKey,
        phoneId: status.phone.id,
        phonePublic: Buffer.from(status.phone.pub_key, 'base64url'),
        room: room.room,
      })
      log(`code      ${code}   (phone: ${status.phone.name})`)
    }
    if (status.status === 'confirmed') {
      await api('POST', `/v1/pair/room/${room.room}/approve`)
      authKey = await deriveAuthKey(identity.privateJwk, Buffer.from(status.phone.pub_key, 'base64url'))
      lastSeq.set(status.phone.id, 0)
      paired = true
      log(`paired    ${status.phone.name} (${status.phone.id})`)
      log('waiting for a message…')
    }
  } else {
    const inbox = await api('GET', '/v1/inbox')
    for (const message of inbox.messages) {
      const frames = []
      for (let index = 0; index < message.frames; index += 1) {
        frames.push(await api('GET', `/v1/msg/${message.id}/frame/${index}`))
      }
      const total = frames.reduce((sum, frame) => sum + frame.length, 0)
      const blob = new Uint8Array(total)
      let offset = 0
      for (const frame of frames) {
        blob.set(frame, offset)
        offset += frame.length
      }

      const opened = await openMessage(blob, {
        identity,
        candidates: [
          { deviceId: message.from_id, authKey, lastSeq: lastSeq.get(message.from_id) ?? 0 },
        ],
        expectedPayloadSha256: message.plain_sha256,
      })
      lastSeq.set(message.from_id, opened.seq)

      log('')
      log(`message   ${opened.header.id}  seq=${opened.seq}  from=${opened.fromName}  ${message.byte_size} bytes`)
      for (const item of opened.items) {
        if (item.type === 'text') log(`  text    ${JSON.stringify(item.text)}`)
        else if (item.type === 'image')
          log(`  image   ${item.mime} ${item.width ?? '?'}x${item.height ?? '?'} ${item.bytes.length} bytes sha=${item.sha256.slice(0, 12)}…`)
        else log(`  audio   ${item.mime} ${item.durationMs ?? 0}ms ${item.bytes.length} bytes sha=${item.sha256.slice(0, 12)}…`)
      }

      log(`  aad     ${new TextDecoder().decode(buildAad(opened.header)).slice(0, 48)}…`)
      log('  result  verified: mac, payload hash, item hashes')

      await api('POST', `/v1/msg/${message.id}/ack`, { body: { stage: 'displayed' } })
      await api('POST', `/v1/msg/${message.id}/ack`, { body: { stage: 'played' } })

      if (ONCE) {
        log('')
        log(`done in ${Math.round((Date.now() - started) / 1000)}s`)
        process.exit(0)
      }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 1200))
}

log('timed out')
process.exit(1)