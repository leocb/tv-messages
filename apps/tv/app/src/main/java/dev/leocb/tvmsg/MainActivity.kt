package dev.leocb.tvmsg

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import dev.leocb.tvmsg.takeover.SleepTimer
import dev.leocb.tvmsg.takeover.Takeover
import dev.leocb.tvmsg.takeover.TakeoverSession
import dev.leocb.tvmsg.ui.AppRoot
import dev.leocb.tvmsg.ui.TvMsgTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {
  private val requestNotifications =
    registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    val graph = (application as TvMsgApp).graph
    handleIntent(intent)
    askForNotifications()

    setContent {
      TvMsgTheme {
        AppRoot(graph = graph, relay = BuildConfig.RELAY_URL)
      }
    }

    lifecycleScope.launch { watchSleep(graph, intent.getLongExtra(EXTRA_IDLE_MS, IDLE_MS)) }

    // TCL blocks third-party foreground services (TclAppBoot forbids
    // startForeground), so the app polls while it is on screen and the LAN
    // helper launches it when something is waiting.
    lifecycleScope.launch {
      repeatOnLifecycle(Lifecycle.State.RESUMED) {
        while (isActive) {
          if (graph.store.pairing != null) {
            val added = runCatching { graph.sync.pollOnce() }.getOrNull()
            if (added != null) {
              // A read that returns nothing is still an answer: the queue is empty.
              graph.polled = true
              if (added.isNotEmpty()) {
                graph.messages.value = graph.history.all()
                graph.showNewest.value = true
              }
            }
          }
          delay(4_000)
        }
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleIntent(intent)
  }

  override fun onResume() {
    super.onResume()
    val graph = (application as TvMsgApp).graph
    graph.inForeground = true
    graph.refreshHistory()
    graph.audio.request()
  }

  override fun onPause() {
    val graph = (application as TvMsgApp).graph
    graph.inForeground = false
    graph.releaseAudioFocus()
    super.onPause()
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.action == KeyEvent.ACTION_DOWN) {
      // Any key during a takeover is somebody at the remote: a woken session
      // stays on, however long it has been idle.
      (application as TvMsgApp).graph.session?.interacted = true
    }
    return super.dispatchKeyEvent(event)
  }

  private fun handleIntent(intent: Intent?) {
    val deepLinked = intent?.action == Intent.ACTION_VIEW && intent.data?.scheme == "tvmsg"
    if (!deepLinked && intent?.getBooleanExtra(EXTRA_SHOW_NEWEST, false) != true) return

    val graph = (application as TvMsgApp).graph
    if (graph.session == null) {
      // Latched once: Home Assistant repeats this link every 18 s while the TV
      // is slow to come up, and a retry must not turn a wake into a takeover
      // that never powers the set off.
      val woken = Takeover.woken(intent?.data?.getQueryParameter(Takeover.WAKE_PARAM))
      val session = TakeoverSession(woken = woken, returns = !woken && !graph.inForeground)
      graph.polled = false
      graph.session = session
      if (session.returns) lifecycleScope.launch { closeIfNothingShows(graph, session) }
    }
    graph.showNewest.value = true
    graph.refreshHistory()
  }

  /**
   * A doorbell can land a second after another launch already drained the
   * queue. An awake takeover that finds nothing to show still hands the screen
   * back instead of sitting on the app's home screen over a film.
   */
  private suspend fun closeIfNothingShows(graph: AppGraph, session: TakeoverSession) {
    delay(AWAKE_GRACE_MS)
    if (graph.session !== session) return
    if (graph.messages.value.any { !it.played }) return

    graph.session = null
    Takeover.handBack(graph::releaseAudioFocus, ::finishAndRemoveTask)
  }

  /**
   * A takeover started by Home Assistant waking a sleeping panel powers it off
   * again after a minute of silence, counted from the moment the queue drained.
   * Any remote input kills the countdown for good: the TV is somebody's.
   *
   * Lives as long as the activity: the app can be on screen before a session
   * starts, and every session gets a fresh countdown.
   */
  private suspend fun watchSleep(graph: AppGraph, idleMs: Long) {
    var watched: TakeoverSession? = null
    var timer = SleepTimer(idleMs)
    while (true) {
      delay(500)
      val session = graph.session
      if (session !== watched) {
        watched = session
        timer = SleepTimer(idleMs)
      }
      if (session == null || !session.woken) continue
      if (session.interacted) {
        graph.session = null
        continue
      }

      val drained = graph.polled && graph.messages.value.none { !it.played }
      if (!timer.shouldSleep(SystemClock.elapsedRealtime(), drained, session.interacted)) continue

      graph.session = null
      withContext(Dispatchers.IO) { runCatching { requestSleep() } }
      return
    }
  }

  private fun requestSleep() {
    val webhook = BuildConfig.HA_SLEEP_WEBHOOK
    if (webhook.isBlank()) {
      android.util.Log.i("tvmsg", "no sleep webhook configured; leaving the TV on")
      return
    }

    val connection = (URL(webhook).openConnection() as HttpURLConnection).apply {
      requestMethod = "POST"
      connectTimeout = 4_000
      readTimeout = 4_000
      doOutput = true
      setRequestProperty("content-type", "application/json")
    }
    try {
      connection.outputStream.use { it.write("{\"reason\":\"idle\"}".toByteArray()) }
      connection.responseCode
    } finally {
      connection.disconnect()
    }
  }

  private fun askForNotifications() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
    if (!granted) requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
  }

  companion object {
    const val EXTRA_SHOW_NEWEST = "showNewest"
    /** Test hook: `am start --el idleMs 5000` shortens the sleep countdown for one session. */
    const val EXTRA_IDLE_MS = "idleMs"
    /** How long a woken takeover waits, after showing everything, before powering off again. */
    private const val IDLE_MS = 60 * 1000L
    /** An awake takeover that never finds anything to show gives the screen back after this. */
    private const val AWAKE_GRACE_MS = 20 * 1000L
  }
}