import { Hono } from 'hono'
import type { AppEnv, MessageRow, MessageStage } from '../types'
import { STAGES, badRequest, conflict, notFound, stageRank } from '../types'
import { requireDevice, requireKind } from '../auth'
import { json, oneOf, str, uuid } from '../lib/validate'
import { maxFrameBytes, maxMessageBytes, maxTvBytes, messageTtlMs } from '../env'
import { deleteFrames, frameKey } from '../lib/storage'
import { ringDoorbell, ringWebhook } from '../push'
import { allow } from '../lib/rate-limit'

export const messageRoutes = new Hono<AppEnv>()

messageRoutes.use('*', requireDevice)

/**
 * One encrypted frame. Idempotent, resumable, streamed straight into R2 so the
 * Worker never buffers ciphertext. The client decides the frame count and
 * commits once all frames are present.
 */
messageRoutes.put('/msg/:id/frame/:n', requireKind('phone'), async (c) => {
  const device = c.get('device')
  const limit = await allow(c.env.DB, `frame:${device.id}`, 600, 60 * 60 * 1000)
  if (!limit.allowed) return c.json({ error: 'upload rate limit exceeded' }, 429)

  const messageId = uuid(c.req.param('id'), 'id')
  const frame = Number(c.req.param('n'))

  if (!Number.isInteger(frame) || frame < 0 || frame > 63) badRequest('frame index must be 0..63')

  const length = Number(c.req.header('content-length') ?? '0')
  if (!Number.isFinite(length) || length <= 0) badRequest('content-length is required')
  if (length > maxFrameBytes(c.env)) {
    return c.json({ error: `frame is larger than ${maxFrameBytes(c.env)} bytes` }, 413)
  }

  const existing = await c.env.DB.prepare('SELECT id FROM messages WHERE id = ?').bind(messageId).first()
  if (existing) conflict('message already committed')

  const body = c.req.raw.body
  if (!body) badRequest('empty body')

  await c.env.BLOB.put(frameKey(device.tv_id, messageId, frame), body, {
    httpMetadata: { contentType: 'application/octet-stream' },
  })

  return c.body(null, 204)
})

/** Verifies that every frame landed, then makes the message visible. */
messageRoutes.post('/msg/:id/commit', requireKind('phone'), async (c) => {
  const device = c.get('device')
  const limit = await allow(c.env.DB, `commit:${device.id}`, 60, 60 * 60 * 1000)
  if (!limit.allowed) return c.json({ error: 'send rate limit exceeded' }, 429)

  const messageId = uuid(c.req.param('id'), 'id')

  const existing = await c.env.DB.prepare('SELECT id FROM messages WHERE id = ?').bind(messageId).first()
  if (existing) conflict('message already committed')

  const body = await json<Record<string, unknown>>(c.req.raw)
  const urgency = oneOf(body.urgency, 'urgency', ['normal', 'interrupt'] as const)
  const frames = Number(body.frames)
  const plainSha256 = str(body.sha256, 'sha256', 64)

  if (!Number.isInteger(frames) || frames < 1 || frames > 64) badRequest('frames must be 1..64')
  if (!/^[0-9a-f]{64}$/i.test(plainSha256)) badRequest('sha256 must be 64 hex characters')

  let byteSize = 0
  for (let i = 0; i < frames; i += 1) {
    const head = await c.env.BLOB.head(frameKey(device.tv_id, messageId, i))
    if (!head) conflict(`frame ${i} is missing`)
    byteSize += head.size
  }

  if (byteSize === 0) badRequest('message is empty')
  if (byteSize > maxMessageBytes(c.env)) {
    return c.json({ error: `message is larger than ${maxMessageBytes(c.env)} bytes` }, 413)
  }

  const usage = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(byte_size), 0) AS used
       FROM messages WHERE tv_id = ? AND stage != 'played'`,
  )
    .bind(device.tv_id)
    .first<{ used: number }>()

  if ((usage?.used ?? 0) + byteSize > maxTvBytes(c.env)) {
    return c.json({ error: 'TV storage quota exceeded; wait for the TV to drain' }, 413)
  }

  const now = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO messages
       (id, tv_id, from_device_id, urgency, frames, byte_size, plain_sha256, stage, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'stored', ?, ?, ?)`,
  )
    .bind(messageId, device.tv_id, device.id, urgency, frames, byteSize, plainSha256.toLowerCase(), now, now, now + messageTtlMs(c.env))
    .run()

  const tv = await c.env.DB.prepare('SELECT fcm_token FROM devices WHERE id = ? AND kind = ?')
    .bind(device.tv_id, 'tv')
    .first<{ fcm_token: string | null }>()

  const doorbell = { messageId, tvId: device.tv_id, urgency, byteSize }
  c.executionCtx.waitUntil(
    Promise.allSettled([
      ringDoorbell(c.env, tv?.fcm_token ?? null, doorbell),
      ringWebhook(c.env, doorbell),
    ]),
  )

  return c.json({ id: messageId, stage: 'stored', byte_size: byteSize, expires_at: now + messageTtlMs(c.env) }, 201)
})

/** The TV's work queue. Includes `stage` so an interrupted download resumes. */
messageRoutes.get('/inbox', requireKind('tv'), async (c) => {
  const device = c.get('device')
  const rows = await c.env.DB.prepare(
    `SELECT m.id, m.urgency, m.frames, m.byte_size, m.plain_sha256, m.stage, m.created_at,
            d.id AS from_id, d.name AS from_name
       FROM messages m
       JOIN devices d ON d.id = m.from_device_id
      WHERE m.tv_id = ? AND m.stage != 'played' AND m.expires_at > ?
      ORDER BY m.created_at ASC
      LIMIT 100`,
  )
    .bind(device.id, Date.now())
    .all()

  return c.json({ messages: rows.results })
})

/** Frame download. Supports a single byte range so downloads resume. */
messageRoutes.get('/msg/:id/frame/:n', requireKind('tv'), async (c) => {
  const device = c.get('device')
  const message = await loadMessage(c.env.DB, c.req.param('id'))
  if (message.tv_id !== device.id) notFound('unknown message')

  const frame = Number(c.req.param('n'))
  if (!Number.isInteger(frame) || frame < 0 || frame >= message.frames) badRequest('frame out of range')

  const key = frameKey(message.tv_id, message.id, frame)
  const rangeHeader = c.req.header('range')

  if (rangeHeader) {
    const head = await c.env.BLOB.head(key)
    if (!head) notFound('frame is gone')
    const range = parseRange(rangeHeader, head.size)
    if (!range) return c.body(null, 416, { 'content-range': `bytes */${head.size}` })

    const object = await c.env.BLOB.get(key, { range })
    if (!object) notFound('frame is gone')
    return new Response(object.body, {
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(range.length),
        'content-range': `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`,
        'accept-ranges': 'bytes',
      },
    })
  }

  const object = await c.env.BLOB.get(key)
  if (!object) notFound('frame is gone')

  return new Response(object.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(object.size),
      'accept-ranges': 'bytes',
    },
  })
})

/**
 * Stage acks are monotonic and idempotent. `played` is terminal and releases
 * the ciphertext; the metadata row stays so the sender can still see the state.
 */
messageRoutes.post('/msg/:id/ack', requireKind('tv'), async (c) => {
  const device = c.get('device')
  const message = await loadMessage(c.env.DB, c.req.param('id'))
  if (message.tv_id !== device.id) notFound('unknown message')

  const body = await json<Record<string, unknown>>(c.req.raw)
  const stage = oneOf<MessageStage>(body.stage, 'stage', STAGES)

  if (stageRank(stage) <= stageRank(message.stage)) {
    return c.json({ id: message.id, stage: message.stage })
  }

  await c.env.DB.prepare('UPDATE messages SET stage = ?, updated_at = ? WHERE id = ?')
    .bind(stage, Date.now(), message.id)
    .run()

  if (stage === 'played') {
    await deleteFrames(c.env, message.tv_id, message.id, message.frames)
  }

  return c.json({ id: message.id, stage })
})

/** Sender's view: delivery stages for messages it uploaded. */
messageRoutes.get('/outbox', requireKind('phone'), async (c) => {
  const device = c.get('device')
  const since = Number(c.req.query('since') ?? '0')
  const rows = await c.env.DB.prepare(
    `SELECT id, urgency, frames, byte_size, stage, created_at, updated_at, expires_at
       FROM messages
      WHERE from_device_id = ? AND updated_at > ?
      ORDER BY created_at DESC
      LIMIT 100`,
  )
    .bind(device.id, Number.isFinite(since) ? since : 0)
    .all()

  return c.json({ messages: rows.results })
})

/** Sender cancels: drops the ciphertext and the record. */
messageRoutes.delete('/msg/:id', requireKind('phone'), async (c) => {
  const device = c.get('device')
  const message = await loadMessage(c.env.DB, c.req.param('id'))
  if (message.from_device_id !== device.id) notFound('unknown message')

  await deleteFrames(c.env, message.tv_id, message.id, message.frames)
  await c.env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(message.id).run()
  return c.body(null, 204)
})

async function loadMessage(db: D1Database, rawId: string): Promise<MessageRow> {
  const id = uuid(rawId, 'id')
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first<MessageRow>()
  if (!row) notFound('unknown message')
  return row
}

function parseRange(header: string, size: number): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const [, startRaw, endRaw] = match
  if (startRaw === undefined || endRaw === undefined) return null
  if (startRaw === '' && endRaw === '') return null

  let start: number
  let end: number

  if (startRaw === '') {
    const suffix = Number(endRaw)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(startRaw)
    end = endRaw === '' ? size - 1 : Math.min(Number(endRaw), size - 1)
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  if (start < 0 || start > end || start >= size) return null

  return { offset: start, length: end - start + 1 }
}