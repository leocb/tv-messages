import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from './types'
import type { Env } from './env'
import { cleanup } from './cleanup'
import { deviceRoutes, pairingRoutes } from './routes/pairing'
import { messageRoutes } from './routes/messages'
import { pendingRoutes } from './routes/pending'

const app = new Hono<AppEnv>()

app.use(
  '*',
  cors({
    origin: (origin, c) => resolveOrigin(c.env, origin),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['authorization', 'content-type', 'range'],
    exposeHeaders: ['content-range', 'accept-ranges', 'content-length'],
    maxAge: 86400,
  }),
)

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: error.message }, error.status)
  }
  console.error('unhandled error', error)
  return c.json({ error: 'internal error' }, 500)
})

app.notFound((c) => c.json({ error: 'not found' }, 404))

app.get('/v1/health', (c) => c.json({ ok: true, service: 'tv-messages-relay', version: 1 }))

app.route('/v1', pendingRoutes)
app.route('/v1', pairingRoutes)
app.route('/v1', deviceRoutes)
app.route('/v1', messageRoutes)

function resolveOrigin(env: Env, origin: string | undefined): string {
  const allowed = (env.ALLOWED_ORIGIN ?? '*')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

  if (allowed.includes('*')) return origin ?? '*'
  if (origin && allowed.includes(origin)) return origin
  return allowed[0] ?? '*'
}

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanup(env))
  },
} satisfies ExportedHandler<Env>