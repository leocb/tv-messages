/**
 * Fixed-window rate limiting on D1. Atomic enough: the upsert either increments
 * the current window or starts a new one, and RETURNING reports the count.
 * Overshoot is bounded by D1's write serialization, not by luck.
 */
export async function allow(
  db: D1Database,
  bucket: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  const now = Date.now()
  const windowStart = now - (now % windowMs)

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
                      THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(`${bucket}:${windowStart}`, windowStart)
    .first<{ count: number }>()

  const count = row?.count ?? 1
  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    resetAt: windowStart + windowMs,
  }
}

export function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? 'unknown'
}