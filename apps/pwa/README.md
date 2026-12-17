# @tvmsg/pwa

The phone sender. Deployed at **https://msg.leobottaro.com**.

Right now this is a deploy target and diagnostics shell, not the product: it
proves the domain, TLS, install prompt and service worker before there is UI
worth installing. Pairing and the composer are P1.

## Commands

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # tsc -b && vite build -> dist/
npm run deploy     # build + wrangler deploy
npm run icons      # regenerate PNG icons from scripts/make-icons.mjs
```

## Hosting

A static-assets-only Worker (`[assets]` in `wrangler.toml`, no entry point), so
there is no compute in the request path. `custom_domain = true` makes Wrangler
provision the DNS record and certificate for `msg.leobottaro.com` on deploy — the
zone is already on Cloudflare, so nothing has to be clicked in the dashboard.

`workers_dev = true` keeps `tv-messages-pwa.leobottaro.workers.dev` as a fallback
URL for testing a deploy before the domain resolves.

## Relay URL

`VITE_RELAY_URL` is a **build-time** input; Vite inlines it, so it must be present
when `vite build` runs:

```bash
VITE_RELAY_URL=https://relay.msg.leobottaro.com npm run deploy
```

Leave it unset and the shell reports `VITE_RELAY_URL not set` instead of silently
pointing at a relay that does not exist. That is deliberate.

## Caching

- `index.html` and `sw.js` are `no-cache` / revalidate, so a deploy lands on the
  next navigation.
- `/assets/*` is hashed and cached for a year, immutable (`public/_headers`).
- The service worker is network-first for navigations, falling back to the cached
  shell offline. It skips `/v1/*` entirely.

## Icons

`scripts/make-icons.mjs` renders the PNGs from signed-distance shapes and encodes
them with `zlib` — no native image dependency, no binary source assets. Edit the
constants at the top of the file and re-run `npm run icons`.

Outputs: 192, 512, a maskable 512 (content scaled into the 80% safe zone) and a
180px apple-touch-icon.

## Camera

The composer can either pick an image from the gallery or open the rear camera
for a live preview and take a photo with the shutter button. The preview shows
the full sensor frame, with controls to flip between the rear and front camera,
toggle the torch where the device exposes it, and tap a spot to focus there
before continuous autofocus resumes. Selfies are mirrored to match the preview.
A captured frame is encoded to JPEG and then goes through the same 1920 px
downscale/WebP path as a picked image, and the attachment preview shows the
whole photo without cropping.

The scanner and photo camera ask for continuous autofocus (`focusMode`) and
re-apply it once the track is live, because several Android browsers ignore it on
the first pass.

Pinch on the preview zooms the scan: it uses the track's hardware `zoom` when the
camera exposes one, and otherwise crops the frame to the centre before decoding
(the only option on iOS Safari). Page-level pinch zoom is disabled in the viewport
and with an iOS `gesturestart` handler, so the gesture never reaches the document.

## HTTPS is a hard requirement

Camera access (`getUserMedia`, for QR pairing) and audio recording only work in a
secure context. `localhost` is exempt; anything else must be HTTPS. This is also
why the QR scanner cannot fall back to a plain-HTTP LAN address.