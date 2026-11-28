# TV Messages

End-to-end encrypted text, photo and voice messages from a phone to an Android
TV, with the TV taking over the screen to show them.

**Read [`PLAN.md`](./PLAN.md) first** — it holds the decisions, the threat model,
the crypto envelope, the wake-from-standby ladder and the phase plan.

## What exists

| Path | State |
|---|---|
| [`apps/pwa`](./apps/pwa) | Deployed at <https://msg.leobottaro.com> — shell only, P1 adds pairing |
| [`services/relay`](./services/relay) | Working Cloudflare Worker + 20 smoke checks; not public yet |
| `apps/tv` | Not started |
| `packages/protocol` | Not started |

## Local

```bash
# relay
cd services/relay && npm install && npm run db:local
npm run dev                       # 127.0.0.1:8787
node test/smoke.mjs               # 20 checks

# pwa
cd apps/pwa && npm install
npm run dev                       # localhost:5173
```

## Deploy

```bash
cd apps/pwa && npm run deploy                       # msg.leobottaro.com
cd services/relay && npm run deploy                 # needs D1/R2/KV ids + FCM secrets
```

The relay is intentionally not deployed: it has no per-device quota or rate limit
yet, and public TOFU registration with 15 MB uploads is a billable abuse surface.
See "Known gaps" in the relay README.