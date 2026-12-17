package dev.leocb.tvmsg.ui

import android.app.Activity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.leocb.tvmsg.AppGraph
import dev.leocb.tvmsg.data.HistoryStore
import dev.leocb.tvmsg.takeover.Takeover
import kotlinx.coroutines.launch

private enum class Screen { Home, History, Settings, Pairing }

@Composable
fun AppRoot(graph: AppGraph, relay: String) {
  val scope = rememberCoroutineScope()
  val context = LocalContext.current

  var pairing by remember { mutableStateOf(graph.store.pairing) }
  var screen by remember { mutableStateOf(Screen.Home) }
  var playing by remember { mutableStateOf<HistoryStore.Entry?>(null) }
  var peers by remember { mutableStateOf(graph.store.pairing?.peers?.toList() ?: emptyList()) }

  val entries by graph.messages.collectAsStateWithLifecycle()
  val showNewest by graph.showNewest.collectAsStateWithLifecycle()
  val audioFocusLost by graph.audioFocusLost.collectAsStateWithLifecycle()

  // A message arriving while something else is on screen takes over.
  LaunchedEffect(Unit) {
    graph.incoming.collect { entry ->
      if (playing == null) playing = entry
    }
  }

  LaunchedEffect(showNewest, entries) {
    if (!showNewest || playing != null) return@LaunchedEffect

    // Everything unseen plays, oldest first. Already-played history never
    // interrupts, so a doorbell that races the drain does nothing.
    playing = entries.filter { !it.played }.minByOrNull { it.receivedAt }
    graph.showNewest.value = false
  }

  /**
   * A takeover that found the TV on gives the screen back to whatever was
   * showing before it. Called only after the relay was acked: closing the
   * activity kills this scope, and an un-acked message would ring the doorbell
   * again the moment it closes.
   */
  fun leaveTakeover() {
    val session = graph.session
    if (session == null || !session.returns) return
    graph.session = null
    // The window is translucent, so the app underneath never stopped playing —
    // it only lost audio focus and resumes from where it was the moment we give
    // focus back, before closing.
    Takeover.handBack(graph::releaseAudioFocus) {
      (context as? Activity)?.finishAndRemoveTask()
    }
  }

  fun finish(entry: HistoryStore.Entry) {
    scope.launch {
      graph.sync.ackPlayed(entry.id)
      graph.history.markPlayed(entry.id)
      graph.refreshHistory()
      // Next unseen message, oldest first, until none are left.
      val next = graph.history.all()
        .filter { !it.played }
        .minByOrNull { it.receivedAt }
      playing = next
      if (next == null) leaveTakeover()
    }
  }

  fun dismiss(entry: HistoryStore.Entry) {
    playing = null
    scope.launch {
      graph.sync.ackPlayed(entry.id)
      graph.history.markPlayed(entry.id)
      graph.refreshHistory()
      leaveTakeover()
    }
  }

  val current = playing
  val currentPairing = pairing

  when {
    currentPairing == null || screen == Screen.Pairing -> PairingScreen(
      graph = graph,
      relay = currentPairing?.relay ?: relay,
      onPaired = {
        pairing = graph.store.pairing
        peers = pairing?.peers?.toList() ?: emptyList()
        screen = Screen.Home
      },
    )

    current != null -> PlayerScreen(
      entry = current,
      history = graph.history,
      focusLost = audioFocusLost,
      onFinished = { finish(current) },
      onDismiss = { dismiss(current) },
      onOpenHistory = {
        // History means the person took the wheel: keep the app open, never
        // hand the screen back, and never power the panel off.
        graph.session = null
        dismiss(current)
        screen = Screen.History
      },
    )

    screen == Screen.History -> HistoryScreen(
      entries = entries,
      onPlay = { entry -> playing = entry },
      onClear = {
        graph.history.clear()
        graph.refreshHistory()
      },
      onBack = { screen = Screen.Home },
    )

    screen == Screen.Settings -> SettingsScreen(
      peers = peers,
      tvName = currentPairing.name,
      relay = currentPairing.relay,
      onUnpair = { peer ->
        scope.launch {
          runCatching { dev.leocb.tvmsg.net.RelayClient(currentPairing.relay, currentPairing.token).unpair(peer.deviceId) }
          graph.store.removePeer(peer.deviceId)
          peers = graph.store.pairing?.peers?.toList() ?: emptyList()
        }
      },
      onBack = { screen = Screen.Home },
    )

    else -> HomeScreen(
      lastEntry = entries.firstOrNull(),
      listening = true,
      onHistory = { screen = Screen.History },
      onSettings = { screen = Screen.Settings },
      onPairAnother = { screen = Screen.Pairing },
    )
  }
}