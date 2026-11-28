import type { Identity } from '../protocol'
import { generateIdentity, b64u, unb64u } from '../protocol'
import * as idb from './idb'

const IDENTITY_KEY = 'identity'
const PAIRING_KEY = 'pairing'
const SEQ_KEY = 'seq'

export interface StoredIdentity {
  id: string
  name: string
  /** b64u, 65-byte P-256 point. */
  publicKey: string
  privateJwk: JsonWebKey
}

export interface StoredPairing {
  /** Device id issued for this pairing. Fresh each time, so one phone can pair twice. */
  deviceId: string
  tvId: string
  tvName: string
  tvPublic: string
  token: string
  authKey: string
  relay: string
  pairedAt: number
}

export async function ensureIdentity(): Promise<StoredIdentity> {
  const existing = await idb.get<StoredIdentity>(IDENTITY_KEY)
  if (existing) return existing

  const identity: Identity = await generateIdentity()
  const stored: StoredIdentity = {
    id: crypto.randomUUID(),
    name: 'Phone',
    publicKey: b64u(identity.publicKey),
    privateJwk: identity.privateJwk,
  }
  await idb.set(IDENTITY_KEY, stored)
  return stored
}

export async function saveIdentityName(name: string): Promise<void> {
  const identity = await ensureIdentity()
  await idb.set(IDENTITY_KEY, { ...identity, name })
}

export async function identityPublicKey(identity: StoredIdentity): Promise<Uint8Array> {
  return unb64u(identity.publicKey)
}

export async function loadPairing(): Promise<StoredPairing | undefined> {
  return idb.get<StoredPairing>(PAIRING_KEY)
}

export async function savePairing(pairing: StoredPairing): Promise<void> {
  await idb.set(PAIRING_KEY, pairing)
}

export async function clearPairing(): Promise<void> {
  await idb.del(PAIRING_KEY)
}

export async function nextSeq(tvId: string): Promise<number> {
  const key = `${SEQ_KEY}:${tvId}`
  const current = (await idb.get<number>(key)) ?? 0
  const next = current + 1
  await idb.set(key, next)
  return next
}