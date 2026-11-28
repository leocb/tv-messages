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

    graph.lastInputAt = SystemClock.elapsedRealtime()

    setContent {
      TvMsgTheme {
        AppRoot(graph = graph, relay = BuildConfig.RELAY_URL)
      }
    }

    lifecycleScope.launch { watchIdle(graph, intent.getLongExtra(EXTRA_IDLE_MS, IDLE_MS)) }

    // TCL blocks third-party foreground services (TclAppBoot forbids
    // startForeground), so the app polls while it is on screen and the LAN
    // helper launches it when something is waiting.
    lifecycleScope.launch {
      repeatOnLifecycle(Lifecycle.State.RESUMED) {
        while (isActive) {
          if (graph.store.pairing != null) {
            val added = runCatching { graph.sync.pollOnce() }.getOrDefault(emptyList())
            if (added.isNotEmpty()) {
              graph.messages.value = graph.history.all()
              graph.showNewest.value = true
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
    (application as TvMsgApp).graph.refreshHistory()
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    (application as TvMsgApp).graph.lastInputAt = SystemClock.elapsedRealtime()
    return super.dispatchKeyEvent(event)
  }

  private fun handleIntent(intent: Intent?) {
    val deepLinked = intent?.action == Intent.ACTION_VIEW && intent.data?.scheme == "tvmsg"
    if (deepLinked || intent?.getBooleanExtra(EXTRA_SHOW_NEWEST, false) == true) {
      val graph = (application as TvMsgApp).graph
      graph.wokeForMessage = true
      graph.showNewest.value = true
      graph.refreshHistory()
    }
  }

  /**
   * When this session was started for a message, power the TV off again once the
   * queue has drained and the remote has been untouched for ten minutes. The
   * panel cannot be powered down from an unprivileged app on an integrated TV,
   * so this asks Home Assistant over the LAN.
   */
  private suspend fun watchIdle(graph: AppGraph, idleMs: Long) {
    while (true) {
      delay(30_000)
      if (!graph.wokeForMessage) continue
      if (graph.messages.value.any { !it.played }) continue
      if (SystemClock.elapsedRealtime() - graph.lastInputAt < idleMs) continue

      graph.wokeForMessage = false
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
    /** Test hook: `am start --el idleMs 60000` shortens the idle timeout for one session. */
    const val EXTRA_IDLE_MS = "idleMs"
    private const val IDLE_MS = 10 * 60 * 1000L
  }
}