export interface Env {
  DB: D1Database
  BLOB: R2Bucket
  CACHE: KVNamespace

  /** Comma separated origins, or "*". */
  ALLOWED_ORIGIN: string
  MESSAGE_TTL_DAYS: string
  MAX_MESSAGE_BYTES: string
  MAX_FRAME_BYTES: string
  MAX_TV_BYTES: string
  /** Optional: Home Assistant webhook that wakes the TV and opens the app. */
  HA_WEBHOOK_URL?: string

  FCM_PROJECT_ID: string
  FCM_CLIENT_EMAIL: string
  /** Service account private key. Literal "\n" sequences are normalised. */
  FCM_PRIVATE_KEY: string
}

export function maxMessageBytes(env: Env): number {
  return Number(env.MAX_MESSAGE_BYTES || 15 * 1024 * 1024)
}

export function maxFrameBytes(env: Env): number {
  return Number(env.MAX_FRAME_BYTES || 1024 * 1024)
}

export function maxTvBytes(env: Env): number {
  return Number(env.MAX_TV_BYTES || 200 * 1024 * 1024)
}

export function messageTtlMs(env: Env): number {
  return Number(env.MESSAGE_TTL_DAYS || 7) * 24 * 60 * 60 * 1000
}