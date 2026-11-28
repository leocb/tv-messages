import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import type { Context } from 'hono'
import type { AppEnv, Device, DeviceKind } from './types'
import { sha256Hex } from './lib/bytes'

/** Resolves `Authorization: Bearer <token>` to a device row. */
export const requireDevice = createMiddleware<AppEnv>(async (c, next) => {
  const device = await resolveDevice(c)
  c.set('device', device)
  await next()
})

export function requireKind(kind: DeviceKind) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (c.get('device').kind !== kind) {
      throw new HTTPException(403, { message: `${kind} device required` })
    }
    await next()
  })
}

export async function resolveDevice(c: Context<AppEnv>): Promise<Device> {
  const header = c.req.header('authorization') ?? ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  if (!token) throw new HTTPException(401, { message: 'missing bearer token' })

  const hash = await sha256Hex(token)
  const row = await c.env.DB.prepare(
    `SELECT id, kind, name, tv_id, pub_key, fcm_token
       FROM devices WHERE token_hash = ?`,
  )
    .bind(hash)
    .first<Device>()

  if (!row) throw new HTTPException(401, { message: 'unknown device' })

  const now = Date.now()
  c.executionCtx.waitUntil(
    c.env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ? AND last_seen_at < ?')
      .bind(now, row.id, now - 60 * 60 * 1000)
      .run()
      .catch(() => undefined),
  )

  return row
}