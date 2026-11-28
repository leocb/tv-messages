#!/usr/bin/env node
/**
 * Decodes a QR code from a PNG screenshot (e.g. `adb exec-out screencap -p`).
 * Used to drive pairing when the phone is not physically pointed at the TV.
 *
 *   node tools/scan-qr.mjs shot.png
 */
import { inflateSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import jsQR from '../apps/pwa/node_modules/jsqr/dist/jsQR.js'

const file = process.argv[2]
if (!file) {
  console.error('usage: node tools/scan-qr.mjs <screenshot.png>')
  process.exit(2)
}

const buffer = readFileSync(file)
if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')

let offset = 8
let width = 0
let height = 0
let colorType = 0
const idat = []

while (offset < buffer.length) {
  const length = buffer.readUInt32BE(offset)
  const type = buffer.toString('ascii', offset + 4, offset + 8)
  const data = buffer.subarray(offset + 8, offset + 8 + length)
  if (type === 'IHDR') {
    width = data.readUInt32BE(0)
    height = data.readUInt32BE(4)
    const bitDepth = data[8]
    colorType = data[9]
    const interlace = data[12]
    if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
      throw new Error(`unsupported PNG (depth ${bitDepth}, colour ${colorType}, interlace ${interlace})`)
    }
  } else if (type === 'IDAT') {
    idat.push(data)
  } else if (type === 'IEND') {
    break
  }
  offset += 12 + length
}

const channels = colorType === 6 ? 4 : 3
const raw = inflateSync(Buffer.concat(idat))
const stride = width * channels
const pixels = Buffer.alloc(width * height * 4)
const previous = Buffer.alloc(stride)
const current = Buffer.alloc(stride)

let position = 0
for (let y = 0; y < height; y += 1) {
  const filter = raw[position]
  position += 1
  raw.copy(current, 0, position, position + stride)
  position += stride

  for (let x = 0; x < stride; x += 1) {
    const left = x >= channels ? current[x - channels] : 0
    const up = previous[x]
    const upLeft = x >= channels ? previous[x - channels] : 0
    let value = current[x]
    switch (filter) {
      case 1: value += left; break
      case 2: value += up; break
      case 3: value += (left + up) >> 1; break
      case 4: {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
        break
      }
      default: break
    }
    current[x] = value & 0xff
  }

  for (let x = 0; x < width; x += 1) {
    const source = x * channels
    const target = (y * width + x) * 4
    pixels[target] = current[source]
    pixels[target + 1] = current[source + 1]
    pixels[target + 2] = current[source + 2]
    pixels[target + 3] = 255
  }

  current.copy(previous)
}

const result = jsQR(new Uint8ClampedArray(pixels), width, height, { inversionAttempts: 'attemptBoth' })
if (!result) {
  console.error('no QR code found')
  process.exit(1)
}
console.log(result.data)