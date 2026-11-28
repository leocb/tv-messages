import type { Env } from './env'
import { deleteFrames } from './lib/storage'

/**
 * Daily cron. The relay is the only durable copy until the TV acks, so this is a
 * backstop against a dead TV, not the primary delete path.
 */
export async function cleanup(env: Env): Promise<void> {
  const now = Date.now()

  const expired = await env.DB.prepare(
    'SELECT id, tv_id, frames FROM messages WHERE expires_at < ? LIMIT 200',
  )
    .bind(now)
    .all<{ id: string; tv_id: string; frames: number }>()

  for (const row of expired.results) {
    await deleteFrames(env, row.tv_id, row.id, row.frames)
  }

  await env.DB.prepare('DELETE FROM messages WHERE expires_at < ?').bind(now).run()
  await env.DB.prepare(`DELETE FROM pairing_rooms WHERE expires_at < ? OR status = 'cancelled'`)
    .bind(now)
    .run()

  await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?')
    .bind(now - 24 * 60 * 60 * 1000)
    .run()
}