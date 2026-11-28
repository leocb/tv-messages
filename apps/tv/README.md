# TV Messages — Android TV receiver

Kotlin + Compose app that pairs with the phone, decrypts messages, and takes over
the screen. Built and tested on a TCL G08 (Android 14, armeabi-v7a).

## Build and install

```bash
export JAVA_HOME="/Users/leocb/Library/Java/JavaVirtualMachines/ms-21.0.10/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"

./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n dev.leocb.tvmsg.debug/dev.leocb.tvmsg.MainActivity
```

The debug build uses the `dev.leocb.tvmsg.debug` package so it can sit next to a
release install. The relay URL is compiled in as `BuildConfig.RELAY_URL`
(`https://relay.msg.leobottaro.com`).

## Pairing

The TV shows a QR and waits. Scanning it makes the phone post its key, both sides
independently derive the same six digits, the phone confirms the digits match,
and then **the remote confirms on the TV**. A photographed QR alone is not enough.

## Playback

| Item | Duration |
|---|---|
| Text | words ÷ 80 wpm, clamped 3–60 s |
| Image | 15 s |
| Audio | to the end, then 700 ms |

Items in one message play in order. When several messages are waiting, they play
oldest first.

| Remote | Action |
|---|---|
| OK / Enter / Space | pause / resume |
| Right, media next | skip to the next item |
| Left | open history (dismisses the current message) |
| Back | dismiss, back to the home screen |

## Wake from standby

With TCL's **connected standby** on (`Screenless service`,
`tcl_sys_network_standby_enabled=1`), the TV stays on the network while the panel
and Android sleep: 6466/6467 and 8009 remain open, unlike the default where
everything closes about ten seconds after sleep.

That makes a real wake possible:

```yaml
- action: remote.turn_on
  target:
    entity_id: remote.your_tv
  data:
    activity: "tvmsg://open"
```

Verified from `mWakefulness=Asleep` with the app closed: the set powered up, the
app opened, the screen flashed and the queued message was shown, with no manual
step.

### Deep link

Launching by package name is unreliable after the Play Store change the HA docs
warn about; a deep link is not.

```bash
adb shell am start -a android.intent.action.VIEW -d "tvmsg://open"
```

### Doorbell: n8n polls the relay

Your local domain resolves to a private address for public resolvers too, so a
Cloudflare Worker cannot call anything inside the LAN. n8n polls instead and calls
HA locally (`n8n/tvmsg-doorbell.json`). After editing that workflow in n8n,
deactivate and reactivate it — a PATCH alone leaves the schedule trigger
unregistered while the workflow still reads as active.

## Notes from the hardware

- **No foreground services.** TCL firmware refuses them:
  `TclAppBoot: forbid startForeground … reason=default_borbid`, which then throws
  `ForegroundServiceDidNotStartInTimeException` and kills the app. Polling runs in
  the activity instead, scoped to `RESUMED`.
- **D-pad focus is manual.** Compose does not place focus on its own here, so each
  screen requests focus on the element the person should press, and the focused
  control draws a ring. Without that, the remote does nothing.
- **`armeabi-v7a` only.** No native crypto library is used; the protocol runs on
  JCA (P-256, HKDF, AES-GCM, HMAC) so the 32-bit build is fine.

## Tests

```bash
./gradlew :app:testDebugUnitTest
```

`ProtocolVectorTest` loads `packages/protocol/test/vectors.json` — the same
fixture the TypeScript implementation checks — and asserts that this app derives
the same pairing key and code, decrypts the phone's sealed blob, and rejects
replays and tampering.
## Arrival signal

No sound. A new message flashes the screen white three times on black (170 ms
each) before the content appears. Replaying from history does not flash.

## Auto power-off

If the TV was woken for a message (opened by the HA deep link or a notification),
the app asks Home Assistant to turn the panel off again once the queue has
drained **and** the remote has been untouched for ten minutes. Any key press
resets the timer; a new message cancels it.

The app cannot power off an integrated panel itself — `DEVICE_POWER` is a system
permission — so it POSTs to a LAN webhook:

```bash
curl -X POST http://homeassistant.local:8123/api/webhook/YOUR_ID
```

Set via `BuildConfig.HA_SLEEP_WEBHOOK`. Sessions started by the user (not by a
message) never auto-power-off.

