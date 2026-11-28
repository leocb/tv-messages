#!/usr/bin/env node
/**
 * LAN helper: brings the TV app to the front when a message is waiting.
 *
 * It reads the TV's bearer token straight off the device over adb (debug build),
 * polls the relay inbox, and only touches the TV when there is something to
 * show. It cannot wake a TV that has dropped off the network — see the note
 * further down.
 *
 *   node tools/tv-helper.mjs --serial 192.168.1.50:5555
 *   node tools/tv-helper.mjs --serial 192.168.1.50:5555 --once
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}

const SERIAL = flag('serial', '')
const PKG = flag('pkg', 'dev.leocb.tvmsg')
const ACTIVITY = `${PKG}/${PKG}.MainActivity`
const INTERVAL_MS = Number(flag('interval', '10')) * 1000
const ONCE = args.includes('--once')

if (!SERIAL) {
  console.error('usage: node tools/tv-helper.mjs --serial <adb serial> [--interval 10] [--once]')
  process.exit(2)
}

const adb = async (...command) => {
  const { stdout } = await run('adb', ['-s', SERIAL, ...command], { timeout: 15_000 })
  return stdout
}

let pairing = null
async function loadPairing() {
  const xml = await adb('exec-out', 'run-as', PKG, 'cat', 'shared_prefs/device.xml')
  const raw = xml.match(/<string name="pairing">([\s\S]*?)<\/string>/)?.[1]
  if (!raw) throw new Error('the TV has no pairing yet — pair it from the phone first')
  const unescape = (value) =>
    value
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
  return JSON.parse(unescape(raw))
}

async function pendingMessages() {
  const response = await fetch(`${pairing.relay.replace(/\/+$/, '')}/v1/inbox`, {
    headers: { authorization: `Bearer ${pairing.token}` },
  })
  if (!response.ok) throw new Error(`inbox ${response.status}`)
  const body = await response.json()
  return Array.isArray(body.messages) ? body.messages : []
}

/** true when the app is already the thing on screen. */
async function appIsForeground() {
  const out = await adb('shell', 'dumpsys', 'activity', 'activities')
  return out.includes('topResumedActivity') && out.includes(ACTIVITY.split('/')[0])
}

async function showApp() {
  // Wakeup is a no-op on a sleeping TV that has dropped off Wi-Fi, but harmless.
  await adb('shell', 'input', 'keyevent', '224').catch(() => undefined)
  await adb('shell', 'am', 'start', '-n', ACTIVITY)
}

let lastSeen = null
let lastState = null
const note = (state, message) => {
  if (state === lastState) return
  lastState = state
  console.log(`${new Date().toISOString()}  ${message}`)
}

async function tick() {
  if (!pairing) pairing = await loadPairing()

  const messages = await pendingMessages()
  const newest = messages.at(-1)?.id ?? null

  if (!newest) {
    lastSeen = null
    note('idle', 'no pending messages')
    return
  }

  try {
    const foreground = await appIsForeground()
    if (!foreground) {
      await showApp()
      note(`show:${newest}`, `brought the app forward for ${messages.length} pending message(s)`)
    } else {
      note(`ready:${newest}`, `${messages.length} pending, app already on screen`)
    }
    lastSeen = newest
  } catch (error) {
    note(
      'unreachable',
      `TV unreachable — it is asleep or off the network (${error.code ?? error.message}). ` +
        'Messages stay queued.',
    )
  }
}

console.log(`helper: ${SERIAL}  package ${PKG}  every ${INTERVAL_MS / 1000}s`)

if (ONCE) {
  tick().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
} else {
  await tick().catch((error) => console.error(error.message))
  setInterval(() => {
    tick().catch((error) => console.error(error.message))
  }, INTERVAL_MS)
}

/**
 * Measured on a TCL G08 (Android 14, Wi-Fi): standby removes the device from the
 * network entirely — no ICMP, no adb:5555, no Cast:8009. Nothing on the LAN can
 * wake it, so this helper covers "TV is on but showing something else" only.
 * For "TV asleep", the honest options are an IR blaster, HDMI-CEC, or an
 * Ethernet link that supports Wake-on-LAN.
 */