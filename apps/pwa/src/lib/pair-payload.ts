import { b64u, unb64u } from '../protocol.ts'

export interface PairPayload {
  v: 1
  tvId: string
  tvPublic: string
  room: string
  relay: string
  tvName: string
}

/** `tvmsg://pair?v=1&id=…&pk=…&room=…&relay=…&n=…` */
export function parsePairPayload(raw: string): PairPayload {
  const text = raw.trim()
  if (!text.startsWith('tvmsg://pair')) throw new Error('Not a TV Messages pairing code')

  const query = new URLSearchParams(text.slice(text.indexOf('?') + 1))
  const tvId = query.get('id')
  const tvPublic = query.get('pk')
  const room = query.get('room')
  const relay = query.get('relay')
  if (!tvId || !tvPublic || !room || !relay) throw new Error('Pairing code is missing fields')
  if (query.get('v') !== '1') throw new Error('Unsupported pairing code version')

  const key = unb64u(tvPublic)
  if (key.length !== 65 || key[0] !== 0x04) throw new Error('Pairing code has a bad TV key')

  return { v: 1, tvId, tvPublic, room, relay, tvName: query.get('n') ?? 'TV' }
}

export function buildPairPayload(payload: PairPayload): string {
  const query = new URLSearchParams({
    v: '1',
    id: payload.tvId,
    pk: payload.tvPublic,
    room: payload.room,
    relay: payload.relay,
    n: payload.tvName,
  })
  return `tvmsg://pair?${query.toString()}`
}

export function publicKeyB64(key: Uint8Array): string {
  return b64u(key)
}