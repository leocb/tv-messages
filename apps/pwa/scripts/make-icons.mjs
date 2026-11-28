/**
 * Generates the PNG app icons from code so the repo has no binary design assets
 * and no native image dependency. Run with `node scripts/make-icons.mjs`.
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'public', 'icons')

const BG_TOP = [23, 23, 30]
const BG_BOTTOM = [11, 11, 15]
const INK = [242, 237, 227]
const DOT = [226, 176, 98]

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  header[10] = 0
  header[11] = 0
  header[12] = 0

  const stride = size * 4 + 1
  const raw = Buffer.alloc(stride * size)
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0 // no filter
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// Signed distance to a rounded rectangle, in normalised 0..1 space.
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r)
  const qy = Math.abs(y - cy) - (hh - r)
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
  return outside + Math.min(Math.max(qx, qy), 0) - r
}

// Signed distance to a rotated rounded rectangle.
function sdRotRect(x, y, cx, cy, hw, hh, r, angle) {
  const dx = x - cx
  const dy = y - cy
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return sdRoundRect(dx * cos + dy * sin, -dx * sin + dy * cos, 0, 0, hw, hh, r)
}

/**
 * @param {number} size pixels
 * @param {number} contentScale 1 = full size mark, 0.72 = maskable safe zone
 * @param {boolean} fullBleed background fills the square (maskable)
 */
function render(size, contentScale, fullBleed) {
  const rgba = Buffer.alloc(size * size * 4)
  const samples = 4
  const total = samples * samples

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let bgHits = 0
      let inkHits = 0
      let dotHits = 0

      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const u = (x + (sx + 0.5) / samples) / size
          const v = (y + (sy + 0.5) / samples) / size

          const inBg = fullBleed || sdRoundRect(u, v, 0.5, 0.5, 0.5, 0.5, 0.22) < 0
          if (inBg) bgHits += 1

          // Zoom the mark around the centre.
          const mu = 0.5 + (u - 0.5) / contentScale
          const mv = 0.5 + (v - 0.5) / contentScale

          const bubble = sdRoundRect(mu, mv, 0.5, 0.455, 0.275, 0.185, 0.075)
          const tail = sdRotRect(mu, mv, 0.325, 0.615, 0.052, 0.052, 0.018, Math.PI / 4)
          const dot = Math.hypot(mu - 0.663, mv - 0.385) - 0.045

          const ink = Math.min(bubble, tail) < 0
          if (ink && dot > 0) inkHits += 1
          else if (ink) dotHits += 1
        }
      }

      const i = (y * size + x) * 4
      const bgAlpha = bgHits / total
      const inkAlpha = inkHits / total
      const dotAlpha = dotHits / total

      // Straight alpha over transparent: composite bg, then the dot, then the mark.
      const t = y / (size - 1)
      const bg = [
        BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t,
        BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t,
        BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t,
      ]

      let r
      let g
      let b
      if (inkAlpha >= dotAlpha) {
        // Mark covers the accent dot where both apply (edges only).
        r = bg[0] + (INK[0] - bg[0]) * inkAlpha
        g = bg[1] + (INK[1] - bg[1]) * inkAlpha
        b = bg[2] + (INK[2] - bg[2]) * inkAlpha
      } else {
        r = bg[0] + (DOT[0] - bg[0]) * dotAlpha
        g = bg[1] + (DOT[1] - bg[1]) * dotAlpha
        b = bg[2] + (DOT[2] - bg[2]) * dotAlpha
      }

      rgba[i] = Math.round(r)
      rgba[i + 1] = Math.round(g)
      rgba[i + 2] = Math.round(b)
      rgba[i + 3] = Math.round(bgAlpha * 255)
    }
  }

  return encodePng(size, rgba)
}

mkdirSync(outDir, { recursive: true })

const outputs = [
  { file: 'icon-192.png', size: 192, scale: 1, bleed: false },
  { file: 'icon-512.png', size: 512, scale: 1, bleed: false },
  { file: 'icon-maskable-512.png', size: 512, scale: 0.72, bleed: true },
  { file: 'apple-touch-icon.png', size: 180, scale: 1, bleed: true },
]

for (const { file, size, scale, bleed } of outputs) {
  writeFileSync(join(outDir, file), render(size, scale, bleed))
  console.log(`  ${file}  ${size}x${size}`)
}