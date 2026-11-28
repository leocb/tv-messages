package dev.leocb.tvmsg.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.leocb.tvmsg.data.HistoryStore
import java.text.DateFormat
import java.util.Date

@Composable
fun HomeScreen(
  lastEntry: HistoryStore.Entry?,
  listening: Boolean,
  onHistory: () -> Unit,
  onSettings: () -> Unit,
  onPairAnother: () -> Unit,
) {
  val firstFocus = remember { FocusRequester() }
  var focused by remember { mutableStateOf(false) }
  LaunchedEffect(Unit) { runCatching { firstFocus.requestFocus() } }

  Column(
    modifier = Modifier.fillMaxSize().background(Ink).padding(64.dp),
    verticalArrangement = Arrangement.Center,
  ) {
    Text("TV Messages", color = Paper, fontSize = 44.sp, fontWeight = FontWeight.SemiBold)
    Spacer(Modifier.height(10.dp))
    Text(
      if (listening) "Listening for messages" else "Not listening",
      color = if (listening) Ok else Muted,
      fontSize = 18.sp,
    )

    if (lastEntry != null) {
      Spacer(Modifier.height(36.dp))
      Text("Last message", color = Muted, fontSize = 14.sp, letterSpacing = 2.sp)
      Spacer(Modifier.height(10.dp))
      Text(lastEntry.preview(), color = Paper, fontSize = 26.sp)
      Spacer(Modifier.height(6.dp))
      Text(
        "${lastEntry.fromName} · ${formatTime(lastEntry.receivedAt)}",
        color = Muted,
        fontSize = 16.sp,
      )
    }

    Spacer(Modifier.height(44.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
      Button(
        onClick = onHistory,
        colors = ButtonDefaults.buttonColors(containerColor = Accent, contentColor = Color(0xFF16130C)),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
          .focusRequester(firstFocus)
          .onFocusChanged { focused = it.isFocused }
          .border(if (focused) 3.dp else 0.dp, Paper, RoundedCornerShape(12.dp)),
      ) { Text("History", fontSize = 18.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)) }

      Button(
        onClick = onSettings,
        colors = ButtonDefaults.buttonColors(containerColor = Line, contentColor = Paper),
        shape = RoundedCornerShape(12.dp),
      ) { Text("Settings", fontSize = 18.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)) }

      Button(
        onClick = onPairAnother,
        colors = ButtonDefaults.buttonColors(containerColor = Line, contentColor = Paper),
        shape = RoundedCornerShape(12.dp),
      ) { Text("Pair a phone", fontSize = 18.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)) }
    }
  }
}

@Composable
fun HistoryScreen(
  entries: List<HistoryStore.Entry>,
  onPlay: (HistoryStore.Entry) -> Unit,
  onClear: () -> Unit,
  onBack: () -> Unit,
) {
  BackHandler { onBack() }

  val firstFocus = remember { FocusRequester() }
  LaunchedEffect(entries.size) {
    if (entries.isNotEmpty()) runCatching { firstFocus.requestFocus() }
  }

  Column(modifier = Modifier.fillMaxSize().background(Ink).padding(48.dp)) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Column {
        Text("History", color = Paper, fontSize = 34.sp, fontWeight = FontWeight.SemiBold)
        Text("Kept for 30 days", color = Muted, fontSize = 15.sp)
      }
      Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Button(
          onClick = onClear,
          colors = ButtonDefaults.buttonColors(containerColor = Line, contentColor = Paper),
          shape = RoundedCornerShape(12.dp),
        ) { Text("Clear all") }
        Button(
          onClick = onBack,
          colors = ButtonDefaults.buttonColors(containerColor = Accent, contentColor = Color(0xFF16130C)),
          shape = RoundedCornerShape(12.dp),
        ) { Text("Back") }
      }
    }

    Spacer(Modifier.height(24.dp))

    if (entries.isEmpty()) {
      Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text("No messages yet", color = Muted, fontSize = 20.sp)
      }
    } else {
      LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        itemsIndexed(entries, key = { _, entry -> entry.id }) { index, entry ->
          HistoryRow(
            entry = entry,
            onPlay = { onPlay(entry) },
            modifier = if (index == 0) Modifier.focusRequester(firstFocus) else Modifier,
          )
        }
      }
    }
  }
}

@Composable
private fun HistoryRow(
  entry: HistoryStore.Entry,
  onPlay: () -> Unit,
  modifier: Modifier = Modifier,
) {
  var focused by remember { mutableStateOf(false) }
  Surface(
    onClick = onPlay,
    color = if (focused) Color(0xFF1C1C24) else Panel,
    shape = RoundedCornerShape(14.dp),
    modifier = modifier
      .fillMaxWidth()
      .onFocusChanged { focused = it.isFocused }
      .border(if (focused) 2.dp else 0.dp, Accent, RoundedCornerShape(14.dp)),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 20.dp, vertical = 14.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(18.dp),
    ) {
      Box(
        Modifier
          .background(if (entry.urgency == "interrupt") Accent else Line, androidx.compose.foundation.shape.CircleShape)
          .padding(4.dp),
      ) {}
      Column(modifier = Modifier.weight(1f)) {
        Text(entry.preview(), color = Paper, fontSize = 20.sp, maxLines = 2)
        Spacer(Modifier.height(4.dp))
        Text(
          "${entry.fromName} · ${formatTime(entry.receivedAt)}" + if (entry.played) "" else " · new",
          color = Muted,
          fontSize = 14.sp,
        )
      }
    }
  }
}

@Composable
fun SettingsScreen(
  peers: List<dev.leocb.tvmsg.data.DeviceStore.Peer>,
  tvName: String,
  relay: String,
  onUnpair: (dev.leocb.tvmsg.data.DeviceStore.Peer) -> Unit,
  onBack: () -> Unit,
) {
  BackHandler { onBack() }

  Column(modifier = Modifier.fillMaxSize().background(Ink).padding(56.dp)) {
    Text("Settings", color = Paper, fontSize = 34.sp, fontWeight = FontWeight.SemiBold)
    Spacer(Modifier.height(28.dp))

    Text("Phones", color = Muted, fontSize = 14.sp, letterSpacing = 2.sp)
    Spacer(Modifier.height(8.dp))
    if (peers.isEmpty()) {
      Text("No phones paired", color = Muted, fontSize = 18.sp)
    } else {
      for (peer in peers) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(peer.name, color = Paper, fontSize = 20.sp)
          Button(
            onClick = { onUnpair(peer) },
            colors = ButtonDefaults.buttonColors(containerColor = Line, contentColor = Color(0xFFD9776B)),
            shape = RoundedCornerShape(10.dp),
          ) { Text("Remove") }
        }
      }
    }

    Spacer(Modifier.height(32.dp))
    Text("This TV", color = Muted, fontSize = 14.sp, letterSpacing = 2.sp)
    Spacer(Modifier.height(8.dp))
    Text(tvName, color = Paper, fontSize = 20.sp)
    Text(relay, color = Muted, fontSize = 14.sp)

    Spacer(Modifier.height(32.dp))
    Button(
      onClick = onBack,
      colors = ButtonDefaults.buttonColors(containerColor = Accent, contentColor = Color(0xFF16130C)),
      shape = RoundedCornerShape(12.dp),
    ) { Text("Back", fontSize = 18.sp) }
  }
}

internal fun formatTime(timestamp: Long): String =
  DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(timestamp))