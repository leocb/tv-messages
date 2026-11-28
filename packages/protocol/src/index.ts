/**
 * tvmsg protocol v1 — see docs/protocol.md for the normative byte layout.
 *
 * Deliberately dependency-free: P-256 ECDH, HKDF-SHA256, AES-256-GCM and
 * HMAC-SHA256 all exist in WebCrypto and in the Android JCA, so the Kotlin port
 * uses the same primitives with no native library.
 */

export type Urgency = 'normal' | 'interrupt'

export interface Identity {
  /** Uncompressed P-256 point, 65 bytes. */
  publicKey: Uint8Array
  privateJwk: JsonWebKey
}

export type InputItem =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: string; bytes: Uint8Array; width?: number; height?: number }
  | { type: 'audio'; mime: string; bytes: Uint8Array; durationMs?: number; gainMillibel?: number }

export type Item =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: string; width?: number; height?: number; bytes: Uint8Array; sha256: string }
  | { type: 'audio'; mime: string; durationMs?: number; bytes: Uint8Array; sha256: string; gainMillibel: number }

export interface Header {
  v: 1
  id: string
  to: string
  from: string
  sent: number
  seq: number
  urgency: Urgency
  eph: string
  nonce: string
  mac: string
}

export interface SealedMessage {
  header: Header
  headerJson: string
  /** u32be(headerLen) || headerJson || ciphertext — slice this into relay frames. */
  blob: Uint8Array
  frames: number
  /** SHA-256 of the plaintext payload; commit this to the relay as `sha256`. */
  sha256: string
  size: number
}

export interface OpenedMessage {
  header: Header
  fromDeviceId: string
  seq: number
  urgency: Urgency
  sent: number
  fromName: string
  items: Item[]
}

export interface OpenCandidate {
  deviceId: string
  /** 32-byte pairing key derived from ECDH at pairing time. */
  authKey: Uint8Array
  /** Highest sequence already accepted from this device. */
  lastSeq: number
}

export const FRAME_BYTES = 1024 * 1024
export const MAX_ITEMS_TEXT = 4000

const AUTH_INFO = 'tvmsg/auth/v1'
const MSG_INFO = 'tvmsg/msg/v1'
const AAD_PREFIX = 'tvmsg/msg/v1'
const PAIR_PREFIX = 'tvmsg/pair/v1'

export type ProtocolErrorCode =
  | 'bad-blob'
  | 'unauthenticated'
  | 'replay'
  | 'decrypt-failed'
  | 'integrity'
  | 'oversized'

export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode

  constructor(message: string, code: ProtocolErrorCode) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
  }
}

const te = new TextEncoder()

/** Structural cast: WebCrypto's BufferSource is ArrayBuffer-backed, ours may be typed as ArrayBufferLike. */
const bs = (value: Uint8Array): BufferSource => value as unknown as BufferSource

// ---------------------------------------------------------------- encodings

export function b64u(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function unb64u(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
  const binary = atob(padded + pad)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

export function toHex(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function u32be(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff])
}

export function readU32be(bytes: Uint8Array, offset = 0): number {
  return (
    ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
  )
}

// ------------------------------------------------------------------- digests

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bs(data)))
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return toHex(await sha256(data))
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', bs(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, bs(data)))
}

/** RFC 5869 over WebCrypto's native HKDF. */
export async function hkdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  lengthBits = 256,
): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: bs(salt), info: bs(te.encode(info)) },
    base,
    lengthBits,
  )
  return new Uint8Array(bits)
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!
  return diff === 0
}

// --------------------------------------------------------------------- keys

export async function generateIdentity(): Promise<Identity> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
  }
}

export async function importPublicKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new ProtocolError('public key must be a 65-byte uncompressed P-256 point', 'bad-blob')
  }
  return crypto.subtle.importKey('raw', bs(raw), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
}

async function importPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ])
}

export async function ecdh(privateJwk: JsonWebKey, peerPublic: Uint8Array): Promise<Uint8Array> {
  const priv = await importPrivateKey(privateJwk)
  const pub = await importPublicKey(peerPublic)
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256))
}

/** Symmetric per-pair key. Identical on both sides of the pairing. */
export async function deriveAuthKey(privateJwk: JsonWebKey, peerPublic: Uint8Array): Promise<Uint8Array> {
  return hkdf(await ecdh(privateJwk, peerPublic), new Uint8Array(0), AUTH_INFO)
}

export async function pairingCode(input: {
  tvId: string
  tvPublic: Uint8Array
  phoneId: string
  phonePublic: Uint8Array
  room: string
}): Promise<string> {
  const transcript = [
    PAIR_PREFIX,
    input.tvId,
    b64u(input.tvPublic),
    input.phoneId,
    b64u(input.phonePublic),
    input.room,
  ].join('|')
  const digest = await sha256(te.encode(transcript))
  const value = readU32be(digest, 0)
  return String(value % 1_000_000).padStart(6, '0')
}

// ------------------------------------------------------------------ sealing

export function buildAad(header: Pick<Header, 'id' | 'to' | 'from' | 'sent' | 'seq' | 'urgency' | 'eph' | 'nonce'>): Uint8Array {
  return te.encode(
    [
      AAD_PREFIX,
      header.id,
      header.to,
      header.from,
      String(header.sent),
      String(header.seq),
      header.urgency,
      header.eph,
      header.nonce,
    ].join('|'),
  )
}

/** Fixed key order so the blob is byte-identical across implementations. */
export function serializeHeader(header: Header): string {
  return (
    `{"v":1,"id":"${header.id}","to":"${header.to}","from":"${header.from}",` +
    `"sent":${header.sent},"seq":${header.seq},"urgency":"${header.urgency}",` +
    `"eph":"${header.eph}","nonce":"${header.nonce}","mac":"${header.mac}"}`
  )
}

export interface SealOptions {
  authKey: Uint8Array
  recipientPublic: Uint8Array
  seq: number
  id: string
  toDeviceId: string
  fromDeviceId: string
  fromName: string
  urgency?: Urgency
  sentAt?: number
  items: InputItem[]
  /** Test-vector hooks. Never set these in an app. */
  ephemeralJwk?: JsonWebKey
  nonce?: Uint8Array
}

export async function sealMessage(options: SealOptions): Promise<SealedMessage> {
  const {
    authKey,
    recipientPublic,
    seq,
    id,
    toDeviceId,
    fromDeviceId,
    fromName,
    urgency = 'normal',
    sentAt = Date.now(),
    items,
  } = options

  if (items.length === 0) throw new ProtocolError('message has no items', 'bad-blob')

  const media = concat(...items.filter((item) => item.type !== 'text').map((item) => item.bytes as Uint8Array))

  // Serial, not Promise.all: the offsets are a running total and hashing inside a
  // concurrent map leaves every media item claiming offset 0.
  const manifestItems: Array<Record<string, unknown>> = []
  let offset = 0
  for (const item of items) {
    if (item.type === 'text') {
      if (item.text.length > MAX_ITEMS_TEXT) throw new ProtocolError('text item too long', 'oversized')
      manifestItems.push({ type: 'text', text: item.text })
      continue
    }

    const slice = item.bytes
    const sha = await sha256Hex(slice)
    const entry: Record<string, unknown> = {
      type: item.type,
      mime: item.mime,
      offset,
      length: slice.length,
      sha256: sha,
    }
    if (item.type === 'image') {
      entry.width = item.width
      entry.height = item.height
    } else {
      entry.durationMs = item.durationMs
      entry.gainMillibel = item.gainMillibel ?? 0
    }
    manifestItems.push(entry)
    offset += slice.length
  }

  const manifest = JSON.stringify({ v: 1, sent: sentAt, from_name: fromName, items: manifestItems })
  const manifestBytes = te.encode(manifest)
  const payload = concat(u32be(manifestBytes.length), manifestBytes, media)

  const ephemeral = options.ephemeralJwk
    ? { privateJwk: options.ephemeralJwk, publicKey: await publicFromJwk(options.ephemeralJwk) }
    : await generateIdentity()
  const nonce = options.nonce ?? crypto.getRandomValues(new Uint8Array(12))

  const shared = await ecdh(ephemeral.privateJwk, recipientPublic)
  const key = await hkdf(shared, nonce, MSG_INFO)

  const base = {
    id,
    to: toDeviceId,
    from: fromDeviceId,
    sent: sentAt,
    seq,
    urgency,
    eph: b64u(ephemeral.publicKey),
    nonce: b64u(nonce),
  }

  const aad = buildAad(base)
  const ciphertext = await aesGcmEncrypt(key, nonce, aad, payload)
  const mac = await hmac(authKey, concat(aad, ciphertext))

  const header: Header = { v: 1, ...base, mac: b64u(mac) }
  const headerJson = serializeHeader(header)
  const headerBytes = te.encode(headerJson)
  const blob = concat(u32be(headerBytes.length), headerBytes, ciphertext)

  return {
    header,
    headerJson,
    blob,
    frames: Math.max(1, Math.ceil(blob.length / FRAME_BYTES)),
    sha256: await sha256Hex(payload),
    size: blob.length,
  }
}

async function publicFromJwk(jwk: JsonWebKey): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
  return new Uint8Array(await crypto.subtle.exportKey('raw', key))
}

async function aesGcmEncrypt(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', bs(key), 'AES-GCM', false, ['encrypt'])
  return new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad), tagLength: 128 }, cryptoKey, bs(plaintext)),
  )
}

async function aesGcmDecrypt(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', bs(key), 'AES-GCM', false, ['decrypt'])
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad), tagLength: 128 }, cryptoKey, bs(ciphertext)),
  )
}

// ------------------------------------------------------------------ opening

export interface OpenOptions {
  identity: Identity
  candidates: OpenCandidate[]
  /** The SHA-256 the relay recorded for this message, in hex. */
  expectedPayloadSha256: string
}

export async function openMessage(blob: Uint8Array, options: OpenOptions): Promise<OpenedMessage> {
  if (blob.length < 4) throw new ProtocolError('blob is truncated', 'bad-blob')

  const headerLength = readU32be(blob, 0)
  if (headerLength === 0 || headerLength > 4096 || blob.length < 4 + headerLength + 16) {
    throw new ProtocolError('blob header length is invalid', 'bad-blob')
  }

  const headerJson = new TextDecoder().decode(blob.slice(4, 4 + headerLength))
  let header: Header
  try {
    header = JSON.parse(headerJson) as Header
  } catch {
    throw new ProtocolError('header is not JSON', 'bad-blob')
  }
  if (header.v !== 1 || typeof header.mac !== 'string' || typeof header.seq !== 'number') {
    throw new ProtocolError('unsupported header', 'bad-blob')
  }

  const ciphertext = blob.slice(4 + headerLength)
  const aad = buildAad(header)
  const mac = unb64u(header.mac)

  const candidate = await findCandidate(options.candidates, aad, ciphertext, mac)
  if (!candidate) throw new ProtocolError('message is not from a paired device', 'unauthenticated')
  if (header.seq <= candidate.lastSeq) {
    throw new ProtocolError(`replayed seq ${header.seq} (last ${candidate.lastSeq})`, 'replay')
  }

  const shared = await ecdh(options.identity.privateJwk, unb64u(header.eph))
  const key = await hkdf(shared, unb64u(header.nonce), MSG_INFO)

  let payload: Uint8Array
  try {
    payload = await aesGcmDecrypt(key, unb64u(header.nonce), aad, ciphertext)
  } catch {
    throw new ProtocolError('decryption failed', 'decrypt-failed')
  }

  const actual = await sha256Hex(payload)
  if (options.expectedPayloadSha256 && actual !== options.expectedPayloadSha256.toLowerCase()) {
    throw new ProtocolError('payload hash does not match the committed hash', 'integrity')
  }

  const manifest = parseManifest(payload)
  const items = await buildItems(manifest)
  return {
    header,
    fromDeviceId: header.from,
    seq: header.seq,
    urgency: header.urgency,
    sent: header.sent,
    fromName: manifest.fromName,
    items,
  }
}

async function findCandidate(
  candidates: OpenCandidate[],
  aad: Uint8Array,
  ciphertext: Uint8Array,
  mac: Uint8Array,
): Promise<OpenCandidate | null> {
  const data = concat(aad, ciphertext)
  for (const candidate of candidates) {
    if (timingSafeEqual(await hmac(candidate.authKey, data), mac)) return candidate
  }
  return null
}

interface ParsedManifest {
  fromName: string
  sent: number
  items: Array<Record<string, unknown>>
  media: Uint8Array
}

function parseManifest(payload: Uint8Array): ParsedManifest {
  if (payload.length < 4) throw new ProtocolError('payload is truncated', 'bad-blob')
  const manifestLength = readU32be(payload, 0)
  if (manifestLength === 0 || manifestLength > 65536 || payload.length < 4 + manifestLength) {
    throw new ProtocolError('manifest length is invalid', 'bad-blob')
  }

  const manifestJson = new TextDecoder().decode(payload.slice(4, 4 + manifestLength))
  let manifest: { v: number; sent: number; from_name: string; items: Array<Record<string, unknown>> }
  try {
    manifest = JSON.parse(manifestJson)
  } catch {
    throw new ProtocolError('manifest is not JSON', 'bad-blob')
  }
  if (manifest.v !== 1 || !Array.isArray(manifest.items)) {
    throw new ProtocolError('unsupported manifest', 'bad-blob')
  }

  return {
    fromName: String(manifest.from_name ?? ''),
    sent: Number(manifest.sent) || 0,
    items: manifest.items,
    media: payload.slice(4 + manifestLength),
  }
}

async function buildItems(manifest: ParsedManifest): Promise<Item[]> {
  const items: Item[] = []

  for (const raw of manifest.items) {
    if (raw.type === 'text') {
      items.push({ type: 'text', text: String(raw.text ?? '') })
      continue
    }
    if (raw.type !== 'image' && raw.type !== 'audio') {
      throw new ProtocolError(`unknown item type ${String(raw.type)}`, 'bad-blob')
    }
    const offset = Number(raw.offset)
    const length = Number(raw.length)
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0) {
      throw new ProtocolError('item range is invalid', 'bad-blob')
    }
    if (offset + length > manifest.media.length) {
      throw new ProtocolError('item range exceeds payload', 'bad-blob')
    }

    const bytes = manifest.media.slice(offset, offset + length)
    const digest = await sha256Hex(bytes)
    if (digest !== String(raw.sha256 ?? '').toLowerCase()) {
      throw new ProtocolError('item hash mismatch', 'integrity')
    }

    if (raw.type === 'image') {
      items.push({
        type: 'image',
        mime: String(raw.mime ?? 'image/webp'),
        bytes,
        sha256: digest,
        width: Number(raw.width) || undefined,
        height: Number(raw.height) || undefined,
      })
    } else {
      items.push({
        type: 'audio',
        mime: String(raw.mime ?? 'audio/mp4'),
        bytes,
        sha256: digest,
        durationMs: Number(raw.durationMs) || undefined,
        gainMillibel: Number(raw.gainMillibel) || 0,
      })
    }
  }

  return items
}

/** Splits a sealed blob into relay frames. */
export function splitFrames(blob: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = []
  for (let offset = 0; offset < blob.length; offset += FRAME_BYTES) {
    frames.push(blob.slice(offset, Math.min(offset + FRAME_BYTES, blob.length)))
  }
  return frames.length ? frames : [new Uint8Array(0)]
}

/** Text-only reading time, 80 words per minute, clamped 3–60 s. */
export function readingTimeMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const ms = (words / 80) * 60_000
  return Math.min(60_000, Math.max(3_000, Math.round(ms)))
}