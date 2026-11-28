import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { badRequest, conflict, notFound } from '../types'
import { randomToken } from '../lib/bytes'
import { b64uToken, hex, json, str, uuid } from '../lib/validate'
import { requireDevice } from '../auth'
import { allow, clientIp } from '../lib/rate-limit'

interface RoomRow {
  room: string
  tv_id: string
  phone_id: string | null
  phone_name: string | null
  phone_pub: string | null
  phone_token_hash: string | null
  status: 'waiting' | 'joined' | 'confirmed' | 'approved' | 'cancelled'
  created_at: number
  expires_at: number
}

const ROOM_TTL_MS = 5 * 60 * 1000
const ROOM_EXTENDED_TTL_MS = 10 * 60 * 1000

export const pairingRoutes = new Hono<AppEnv>()

/**
 * First run: the TV registers itself (trust on first use) and opens a room.
 * Re-pairing an existing TV requires its bearer token.
 */
pairingRoutes.post('/pair/room', async (c) => {
  const limit = await allow(c.env.DB, `pair:${clientIp(c.req.raw)}`, 10, 10 * 60 * 1000)
  if (!limit.allowed) return c.json({ error: 'too many pairing attempts' }, 429)

  const body = await json<Record<string, unknown>>(c.req.raw)
  const tvId = uuid(body.tv_id, 'tv_id')
  const name = str(body.name, 'name', 64)
  const pubKey = b64uToken(body.pub_key, 'pub_key')
  const tokenHash = hex(body.token_hash, 'token_hash', 64)

  const existing = await c.env.DB.prepare('SELECT id, token_hash FROM devices WHERE id = ?')
    .bind(tvId)
    .first<{ id: string; token_hash: string }>()

  if (existing) {
    if (existing.token_hash !== tokenHash) conflict('device already registered')
  } else {
    const now = Date.now()
    await c.env.DB.prepare(
      `INSERT INTO devices (id, kind, name, tv_id, pub_key, token_hash, created_at, last_seen_at)
       VALUES (?, 'tv', ?, ?, ?, ?, ?, ?)`,
    )
      .bind(tvId, name, tvId, pubKey, tokenHash, now, now)
      .run()
  }

  const room = randomToken(24)
  const now = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO pairing_rooms (room, tv_id, status, created_at, expires_at)
     VALUES (?, ?, 'waiting', ?, ?)`,
  )
    .bind(room, tvId, now, now + ROOM_TTL_MS)
    .run()

  return c.json({ room, tv_id: tvId, expires_at: now + ROOM_TTL_MS }, 201)
})

/** Polled by both sides while the pairing screen is open. */
pairingRoutes.get('/pair/room/:room', async (c) => {
  const room = await loadRoom(c.env.DB, c.req.param('room'))
  return c.json({
    room: room.room,
    tv_id: room.tv_id,
    status: room.status,
    expires_at: room.expires_at,
    phone: room.phone_id
      ? {
          id: room.phone_id,
          name: room.phone_name,
          pub_key: room.phone_pub,
        }
      : null,
  })
})

/** The phone proposes its own bearer token, so the server never sees one in transit. */
pairingRoutes.post('/pair/room/:room/join', async (c) => {
  const limit = await allow(c.env.DB, `join:${clientIp(c.req.raw)}`, 20, 10 * 60 * 1000)
  if (!limit.allowed) return c.json({ error: 'too many pairing attempts' }, 429)

  const room = await loadRoom(c.env.DB, c.req.param('room'))
  if (room.status !== 'waiting') conflict(`room is ${room.status}`)

  const body = await json<Record<string, unknown>>(c.req.raw)
  const phoneId = uuid(body.id, 'id')
  const name = str(body.name, 'name', 64)
  const pubKey = b64uToken(body.pub_key, 'pub_key')
  const tokenHash = hex(body.token_hash, 'token_hash', 64)

  const taken = await c.env.DB.prepare('SELECT id FROM devices WHERE id = ?').bind(phoneId).first()
  if (taken) conflict('device already registered')

  await c.env.DB.prepare(
    `UPDATE pairing_rooms
        SET phone_id = ?, phone_name = ?, phone_pub = ?,
            phone_token_hash = ?, status = 'joined', expires_at = ?
      WHERE room = ?`,
  )
    .bind(phoneId, name, pubKey, tokenHash, Date.now() + ROOM_EXTENDED_TTL_MS, room.room)
    .run()

  return c.json({ status: 'joined' })
})

/**
 * The phone has compared the 6-digit code shown on the TV with the one derived
 * from the transcript hash. The TV still has to be confirmed with the remote.
 */
pairingRoutes.post('/pair/room/:room/confirm', async (c) => {
  const room = await loadRoom(c.env.DB, c.req.param('room'))
  if (room.status !== 'joined') conflict(`room is ${room.status}`)

  const body = await json<Record<string, unknown>>(c.req.raw)
  const phoneId = uuid(body.id, 'id')
  if (room.phone_id !== phoneId) badRequest('id does not match the joined phone')

  await c.env.DB.prepare(
    `UPDATE pairing_rooms SET status = 'confirmed', expires_at = ? WHERE room = ?`,
  )
    .bind(Date.now() + ROOM_EXTENDED_TTL_MS, room.room)
    .run()

  return c.json({ status: 'confirmed' })
})

/** The TV approves with the remote. Only then does the phone become a peer. */
pairingRoutes.post('/pair/room/:room/approve', requireDevice, async (c) => {
  const device = c.get('device')
  if (device.kind !== 'tv') badRequest('only a TV can approve a pairing')

  const room = await loadRoom(c.env.DB, c.req.param('room'))
  if (room.tv_id !== device.id) badRequest('room belongs to another TV')
  if (room.status !== 'confirmed') conflict(`room is ${room.status}`)
  if (!room.phone_id || !room.phone_token_hash || !room.phone_pub) {
    conflict('room has no phone')
  }

  const now = Date.now()
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO devices (id, kind, name, tv_id, pub_key, token_hash, created_at, last_seen_at)
       VALUES (?, 'phone', ?, ?, ?, ?, ?, ?)`,
    ).bind(
      room.phone_id,
      room.phone_name ?? 'Phone',
      room.tv_id,
      room.phone_pub,
      room.phone_token_hash,
      now,
      now,
    ),
    c.env.DB.prepare(`UPDATE pairing_rooms SET status = 'approved' WHERE room = ?`).bind(room.room),
  ])

  return c.json({ status: 'approved', device_id: room.phone_id })
})

pairingRoutes.delete('/pair/room/:room', async (c) => {
  const room = await loadRoom(c.env.DB, c.req.param('room'))
  await c.env.DB.prepare(`UPDATE pairing_rooms SET status = 'cancelled' WHERE room = ?`)
    .bind(room.room)
    .run()
  return c.body(null, 204)
})

async function loadRoom(db: D1Database, roomId: string): Promise<RoomRow> {
  const room = await db.prepare('SELECT * FROM pairing_rooms WHERE room = ?').bind(roomId).first<RoomRow>()
  if (!room) notFound('unknown pairing room')
  if (room.expires_at < Date.now()) notFound('pairing room expired')
  return room
}

export const deviceRoutes = new Hono<AppEnv>()

deviceRoutes.use('*', requireDevice)

/** The TV's paired-devices list, and the phone's view of its own pairing. */
deviceRoutes.get('/devices', async (c) => {
  const device = c.get('device')
  const rows = await c.env.DB.prepare(
    `SELECT id, kind, name, tv_id, created_at, last_seen_at, fcm_token IS NOT NULL AS push_enabled
       FROM devices
      WHERE tv_id = ? AND id != ?
      ORDER BY created_at ASC`,
  )
    .bind(device.tv_id, device.id)
    .all()

  return c.json({ devices: rows.results })
})

deviceRoutes.delete('/devices/:id', async (c) => {
  const device = c.get('device')
  if (device.kind !== 'tv') badRequest('only a TV can unpair devices')

  const target = await c.env.DB.prepare('SELECT id, tv_id FROM devices WHERE id = ?')
    .bind(c.req.param('id'))
    .first<{ id: string; tv_id: string }>()

  if (!target) notFound('unknown device')
  if (target.id === device.id) badRequest('a TV cannot unpair itself')
  if (target.tv_id !== device.id) badRequest('device belongs to another TV')

  await c.env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(target.id).run()
  return c.body(null, 204)
})

/**
 * Registers the hash of a doorbell credential: a token that may only ask how many
 * messages are pending, never read them.
 */
deviceRoutes.post('/notify-token', async (c) => {
  const device = c.get('device')
  if (device.kind !== 'tv') badRequest('only a TV can register a notify token')

  const body = await json<Record<string, unknown>>(c.req.raw)
  const hash = hex(body.token_hash, 'token_hash', 64)

  await c.env.DB.prepare('UPDATE devices SET notify_token_hash = ? WHERE id = ?')
    .bind(hash, device.id)
    .run()
  return c.json({ ok: true })
})

/** Registers (or refreshes) the TV's FCM registration token. */
deviceRoutes.post('/push', async (c) => {
  const device = c.get('device')
  if (device.kind !== 'tv') badRequest('only a TV receives pushes')

  const body = await json<Record<string, unknown>>(c.req.raw)
  const token = str(body.fcm_token, 'fcm_token', 4096)

  await c.env.DB.prepare('UPDATE devices SET fcm_token = ? WHERE id = ?').bind(token, device.id).run()
  return c.json({ ok: true })
})