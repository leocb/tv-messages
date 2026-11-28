import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { sha256Hex } from '../lib/bytes'

/**
 * The only endpoint a notify token can reach.
 *
 * Returns a single boolean: is anything waiting, yes or no. No count, no ids, no
 * sizes, no sender. Contents still require the pairing keys on the TV, and frames
 * are only served to the full device token.
 */
export const pendingRoutes = new Hono<AppEnv>()

pendingRoutes.get('/pending', async (c) => {
  const header = c.req.header('authorization') ?? ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  if (!token) return c.json({ error: 'missing bearer token' }, 401)

  const hash = await sha256Hex(token)
  const device = await c.env.DB.prepare(
    `SELECT tv_id FROM devices
      WHERE kind = 'tv' AND (token_hash = ? OR notify_token_hash = ?)`,
  )
    .bind(hash, hash)
    .first<{ tv_id: string }>()

  if (!device) return c.json({ error: 'unknown token' }, 401)

  const row = await c.env.DB.prepare(
    `SELECT EXISTS(
       SELECT 1 FROM messages
        WHERE tv_id = ? AND stage != 'played' AND expires_at > ?
     ) AS pending`,
  )
    .bind(device.tv_id, Date.now())
    .first<{ pending: number }>()

  return c.json({ pending: (row?.pending ?? 0) === 1 })
})

/**
 * One-shot doorbell. Rings at most once per batch of pending messages: it stamps
 * every currently pending message as notified and reports whether that stamping
 * did anything. Repeated polls while a message waits return `false`, so the TV is
 * not dragged to the foreground over and over.
 */
pendingRoutes.post('/doorbell', async (c) => {
  const header = c.req.header('authorization') ?? ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  if (!token) return c.json({ error: 'missing bearer token' }, 401)

  const hash = await sha256Hex(token)
  const device = await c.env.DB.prepare(
    `SELECT tv_id FROM devices
      WHERE kind = 'tv' AND (token_hash = ? OR notify_token_hash = ?)`,
  )
    .bind(hash, hash)
    .first<{ tv_id: string }>()

  if (!device) return c.json({ error: 'unknown token' }, 401)

  const now = Date.now()

  // The oldest unseen message decides how the doorbell behaves: interrupting or
  // quiet. One bit of metadata, and only to the doorbell credential.
  const oldest = await c.env.DB.prepare(
    `SELECT urgency FROM messages
      WHERE tv_id = ? AND stage != 'played' AND expires_at > ? AND notified_at IS NULL
      ORDER BY created_at ASC LIMIT 1`,
  )
    .bind(device.tv_id, now)
    .first<{ urgency: string }>()

  const result = await c.env.DB.prepare(
    `UPDATE messages
        SET notified_at = ?
      WHERE tv_id = ? AND stage != 'played' AND expires_at > ? AND notified_at IS NULL`,
  )
    .bind(now, device.tv_id, now)
    .run()

  const ring = (result.meta?.changes ?? 0) > 0
  return c.json({ ring, urgency: ring ? (oldest?.urgency ?? 'normal') : null })
})
