#!/usr/bin/env node
/**
 * Sends a message to the TV by reusing the pairing material the TV already has.
 * Used to exercise media paths (audio in particular) without a phone.
 *
 *   adb exec-out run-as dev.leocb.tvmsg.debug cat shared_prefs/device.xml > /tmp/device.xml
 *   node tools/send-test.mjs --prefs /tmp/device.xml --kind audio --seq 900000
 *
 * The seq is deliberately far ahead so it cannot collide with the phone's
 * counter; re-pair afterwards if you need the phone to send again.
 */
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { b64u, sealMessage, splitFrames, unb64u } from '../packages/protocol/src/index.ts'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}

const prefsPath = flag('prefs', '/tmp/device.xml')
const kind = flag('kind', 'audio')
const seq = Number(flag('seq', '900000'))

const xml = readFileSync(prefsPath, 'utf8')
const raw = xml.match(/<string name="pairing">([\s\S]*?)<\/string>/)?.[1]
if (!raw) throw new Error('no pairing in prefs — pair the TV first')
const unescape = (value) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
const pairing = JSON.parse(unescape(raw))
const peer = pairing.peers[0]
if (!peer) throw new Error('pairing has no peer')

const relay = pairing.relay.replace(/\/+$/, '')
const headers = { authorization: `Bearer ${pairing.token}` }

function wav(seconds, frequency) {
  const rate = 22050
  const samples = Math.floor(rate * seconds)
  const buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + samples * 2, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i += 1) {
    const t = i / rate
    const envelope = Math.min(1, t * 6, (seconds - t) * 6)
    const value = Math.sin(2 * Math.PI * frequency * t) * 0.28 +
      Math.sin(2 * Math.PI * frequency * 2 * t) * 0.09
    buffer.writeInt16LE(Math.round(value * envelope * 32767), 44 + i * 2)
  }
  return new Uint8Array(buffer)
}

const items =
  kind === 'audio'
    ? [{ type: 'audio', mime: 'audio/wav', bytes: wav(4, 523.25), durationMs: 4000 }]
    : [{ type: 'text', text: 'Test message from the harness.' }]

const sealed = await sealMessage({
  authKey: unb64u(peer.authKey),
  recipientPublic: unb64u(flag('tv-pub', '')),
  seq,
  id: randomUUID(),
  toDeviceId: pairing.deviceId,
  fromDeviceId: peer.deviceId,
  fromName: peer.name,
  urgency: flag('urgency', 'interrupt'),
  items,
})

const frames = splitFrames(sealed.blob)
for (const [index, frame] of frames.entries()) {
  const response = await fetch(`${relay}/v1/msg/${sealed.header.id}/frame/${index}`, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/octet-stream' },
    body: frame,
  })
  if (!response.ok) throw new Error(`frame ${index}: ${response.status} ${await response.text()}`)
}

const commit = await fetch(`${relay}/v1/msg/${sealed.header.id}/commit`, {
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify({ urgency: sealed.header.urgency, frames: sealed.frames, sha256: sealed.sha256 }),
})
if (!commit.ok) throw new Error(`commit: ${commit.status} ${await commit.text()}`)

console.log(`sent ${kind} ${sealed.header.id} (${sealed.blob.length} bytes, seq ${seq})`)