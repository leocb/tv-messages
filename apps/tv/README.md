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

While the app is visible it holds a transient audio focus request: whatever else
was playing pauses the moment TV Messages covers it, and resumes from the same
spot when the app leaves. Text and image messages take the sound too, not only
voice messages. The request is a plain `GAIN_TRANSIENT`, which asks for a pause
— the `MAY_DUCK` variant is what would leave the other app playing quietly, and
that is not a takeover. A player that never requested audio focus cannot be
silenced by anyone else.

The activity window is **translucent** (every screen paints its own opaque
background). That only pauses the app underneath, never stops it: a video app
that tears its player down in `onStop` — Disney+ does — would otherwise come
back to its detail page with a Resume button. With the window translucent it
stays alive and paused for as long as TV Messages holds audio focus, so
releasing focus and closing returns to the exact frame that was playing.

| Remote | Action |
|---|---|
| OK / Enter / Space | pause / resume |
| Right, media next | skip to the next item |
| Left | open history (dismisses the current message) |
| Back | dismiss; a takeover hands the screen back |

## Takeover sessions

A launch that asks for a message (`tvmsg://open`) is a session, and it ends one
of two ways depending on what Home Assistant labels the launch with:

- `?woke=1` — the set was asleep and HA had to power it on. The app shows the
  queue and, a minute after it drains, asks HA to power the panel off again. Any
  key press during the session kills that countdown for good; the TV is yours.
- `?woke=0` or no parameter — the set was already on. The app plays the queue
  over whatever was on screen, then releases audio focus and closes itself so
  that app resumes playback automatically from where it was paused. Opening
  history (Left) keeps TV Messages in front instead.

The app cannot tell which of the two happened on its own: a sleeping TV has no
process to record the state, and the deep link is the only part of the path that
crosses from HA to the TV. That is why the flag exists and why a missing flag is
read as "already on" — never power off a panel somebody is watching.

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
    activity: "tvmsg://open?woke=1"
```

Verified from `mWakefulness=Asleep` with the app closed: the set powered up, the
app opened and the queued message was shown, with no manual
step. Full automation in [`ha/tv_messages.yaml`](./ha/tv_messages.yaml).

### Deep link

Launching by package name is unreliable after the Play Store change the HA docs
warn about; a deep link is not.

```bash
adb shell am start -a android.intent.action.VIEW -d "tvmsg://open?woke=1"
```

`woke=1` says "this launch powered the set on", so the app will power it off
again. Leave it out when testing against an already-on TV: the app then returns
to whatever was on screen when the queue drains.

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

`TakeoverTest` pins the session rules: a countdown that starts at the drain,
restarts when a message arrives, stays dead after any input, pauses on any
audio-focus loss, and releases audio focus before closing. `TakeoverWindowTest`
pins the theme and manifest settings that keep an already-on takeover
returning to the film underneath instead of its detail page.

## Auto power-off

If the TV was woken for a message (`tvmsg://open?woke=1`), the app asks Home
Assistant to turn the panel off again once the queue has drained **and** one
minute has passed with no remote input. The countdown starts at the drain, not at
the wake, so a long voice message is never cut short; a message arriving during
those sixty seconds restarts it.

Any key press during the session cancels the countdown permanently — Back
included. Somebody touched the remote, so the TV is theirs.

The app cannot power off an integrated panel itself — `DEVICE_POWER` is a system
permission — so it POSTs to a LAN webhook:

```bash
curl -X POST http://homeassistant.local:8123/api/webhook/YOUR_ID
```

Set via `BuildConfig.HA_SLEEP_WEBHOOK`. Sessions started by the user (not by a
message) never auto-power-off, and neither does a takeover that found the set
already on: there is something to return to instead.

