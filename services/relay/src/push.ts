import type { Env } from './env'
import { b64u, pemToPkcs8, utf8 } from './lib/bytes'

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const TOKEN_CACHE_KEY = 'fcm:access-token'

export interface Doorbell {
  messageId: string
  tvId: string
  urgency: 'normal' | 'interrupt'
  byteSize: number
}

/**
 * Rings the TV. The payload carries routing metadata only — never content.
 * Returns false when the token is gone or the push failed; callers must not
 * treat a failed doorbell as a failed delivery, the mailbox is the source of
 * truth and the TV will also see the message on its next inbox poll.
 */
export async function ringDoorbell(env: Env, fcmToken: string | null, event: Doorbell): Promise<boolean> {
  if (!fcmToken) return false
  try {
    const accessToken = await getAccessToken(env)
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${env.FCM_PROJECT_ID}/messages:send`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: fcmToken,
          // FCM data values must be strings.
          data: {
            type: 'tvmsg.message',
            id: event.messageId,
            tv: event.tvId,
            urgency: event.urgency,
            size: String(event.byteSize),
          },
          android: {
            priority: 'high',
            ttl: '3600s',
          },
        },
      }),
    })

    if (response.ok) return true

    const body = await response.text()
    if (response.status === 404 || body.includes('UNREGISTERED') || body.includes('INVALID_ARGUMENT')) {
      await env.DB.prepare('UPDATE devices SET fcm_token = NULL WHERE fcm_token = ?').bind(fcmToken).run()
    }
    console.warn('fcm send failed', response.status, body.slice(0, 300))
    return false
  } catch (error) {
    console.warn('fcm send threw', error instanceof Error ? error.message : error)
    return false
  }
}

/**
 * Home Assistant doorbell. FCM is optional; on this network HA is the reliable
 * channel because it speaks the TV's remote protocol rather than ADB.
 */
export async function ringWebhook(env: Env, event: Doorbell): Promise<boolean> {
  if (!env.HA_WEBHOOK_URL) return false
  try {
    const response = await fetch(env.HA_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    })
    if (!response.ok) {
      console.warn('ha webhook failed', response.status)
      return false
    }
    return true
  } catch (error) {
    console.warn('ha webhook threw', error instanceof Error ? error.message : error)
    return false
  }
}

async function getAccessToken(env: Env): Promise<string> {
  const cached = await env.CACHE.get(TOKEN_CACHE_KEY)
  if (cached) return cached

  const assertion = await signServiceAccountJwt(env)
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })

  if (!response.ok) {
    throw new Error(`fcm token exchange failed: ${response.status} ${await response.text()}`)
  }

  const data = (await response.json()) as { access_token: string; expires_in: number }
  const ttl = Math.max(60, (data.expires_in ?? 3600) - 300)
  await env.CACHE.put(TOKEN_CACHE_KEY, data.access_token, { expirationTtl: ttl })
  return data.access_token
}

/**
 * RS256 JWT for the OAuth2 jwt-bearer grant. Workers support PKCS#8 import and
 * RSASSA-PKCS1-v1_5 signing through Web Crypto, so no dependency is needed.
 */
async function signServiceAccountJwt(env: Env): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = b64u(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const claims = b64u(
    utf8(
      JSON.stringify({
        iss: env.FCM_CLIENT_EMAIL,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat: now,
        exp: now + 3600,
      }),
    ),
  )
  const unsigned = `${header}.${claims}`

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8(env.FCM_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )

  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(unsigned))
  return `${unsigned}.${b64u(signature)}`
}