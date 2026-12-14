package dev.leocb.tvmsg.ui

import android.graphics.BitmapFactory
import android.media.AudioManager
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.progressSemantics
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.media.audiofx.LoudnessEnhancer
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import dev.leocb.tvmsg.data.HistoryStore
import dev.leocb.tvmsg.proto.Protocol
import dev.leocb.tvmsg.takeover.TakeoverAudio
import kotlinx.coroutines.delay
import kotlin.math.pow
import kotlinx.coroutines.isActive
import java.io.File

private const val IMAGE_MS = 15_000L

/**
 * Plays one entry item by item: text for its reading time, images for 15 s,
 * audio to the end. Data saver: media is read from the history store, not held
 * in memory beyond the current item.
 */
@Composable
fun PlayerScreen(
  entry: HistoryStore.Entry,
  history: HistoryStore,
  onFinished: () -> Unit,
  onDismiss: () -> Unit,
  onOpenHistory: () -> Unit,
) {
  val context = LocalContext.current
  val player = remember {
    ExoPlayer.Builder(context)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(C.USAGE_MEDIA)
          .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
          .build(),
        // Focus belongs to the message, not to one audio item: TakeoverAudio
        // holds it so a text message pauses the film too.
        false,
      )
      .build()
      .apply { repeatMode = Player.REPEAT_MODE_OFF }
  }
  DisposableEffect(Unit) { onDispose { player.release() } }

  var index by remember(entry.id) { mutableIntStateOf(0) }
  var paused by remember { mutableStateOf(false) }
  var pausedByFocus by remember { mutableStateOf(false) }
  var progress by remember(entry.id) { mutableFloatStateOf(0f) }
  var skip by remember(entry.id) { mutableIntStateOf(0) }
  var image by remember(entry.id) { mutableStateOf<androidx.compose.ui.graphics.ImageBitmap?>(null) }
  var flash by remember(entry.id) { mutableStateOf(false) }

  val total = entry.items.size
  val item = entry.items.getOrNull(index)

  // Whoever was playing stops for as long as this screen is up, and picks up
  // again when it closes. A plain GAIN_TRANSIENT asks for a pause; only the
  // MAY_DUCK variant would let the other app keep playing quietly.
  val audio = remember {
    TakeoverAudio(context) { change ->
      if (change == AudioManager.AUDIOFOCUS_GAIN) {
        if (pausedByFocus) {
          pausedByFocus = false
          paused = false
        }
      } else if (!paused) {
        pausedByFocus = true
        paused = true
      }
    }
  }
  DisposableEffect(audio) {
    audio.request()
    onDispose { audio.abandon() }
  }

  // Route the system back button to the in-app dismissal instead of leaving the app.
  BackHandler { onDismiss() }

  LaunchedEffect(entry.id) {
    // A new message plays again, whatever stopped the last one.
    paused = false
    pausedByFocus = false
    // Arrival signal: three white flashes on black, then the content. Only for
    // messages that have not been seen; replaying from history stays quiet.
    if (!entry.played) {
      repeat(3) {
        flash = true
        delay(170)
        flash = false
        delay(170)
      }
    }

    for ((position, current) in entry.items.withIndex()) {
      index = position
      progress = 0f
      image = null

      when (current.type) {
        "text" -> runTimer(Protocol.readingTimeMs(current.text ?: ""), { paused }, { skip }, { progress = it })
        "image" -> {
          current.file?.let { path ->
            runCatching { BitmapFactory.decodeFile(path) }.getOrNull()?.let { image = it.asImageBitmap() }
          }
          runTimer(IMAGE_MS, { paused }, { skip }, { progress = it })
        }
        "audio" -> {
          playAudio(context.cacheDir, entry.id, position, history, current, player, { paused }, { skip }) { progress = it }
        }
      }
      if (skip > position) continue
    }
    onFinished()
  }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(Ink)
      .onPreviewKeyEvent { event ->
        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
        when (event.key) {
          Key.DirectionCenter, Key.Enter, Key.Spacebar, Key.MediaPlayPause -> {
            paused = !paused
            true
          }
          Key.DirectionRight, Key.MediaNext -> {
            skip += 1
            progress = 0f
            true
          }
          Key.DirectionLeft -> {
            onOpenHistory()
            true
          }
          else -> false
        }
      },
  ) {
    when (item?.type) {
      "text" -> TextItem(item.text ?: "")
      "image" -> ImageItem(image)
      "audio" -> AudioItem(entry, item)
      else -> Unit
    }

    Row(
      modifier = Modifier
        .align(Alignment.BottomStart)
        .padding(horizontal = 40.dp, vertical = 32.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Box(Modifier.width(6.dp).height(6.dp).background(Accent, androidx.compose.foundation.shape.CircleShape))
      Text(entry.fromName, color = Muted, fontSize = 16.sp)
      Text("·", color = Line, fontSize = 16.sp)
      Text("${index + 1} of $total", color = Muted, fontSize = 16.sp)
      if (paused) {
        Text("·  Paused", color = Accent, fontSize = 16.sp)
      }
    }

    if (flash) {
      Box(Modifier.fillMaxSize().background(Color.White))
    }

    if (total > 1) {
      LinearProgressIndicator(
        progress = { (index + progress) / total },
        modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(2.dp).progressSemantics(),
        color = Accent,
        trackColor = Line,
        drawStopIndicator = {},
        gapSize = 0.dp,
      )
    }
  }
}

@Composable
private fun TextItem(text: String) {
  Box(Modifier.fillMaxSize().padding(horizontal = 120.dp), contentAlignment = Alignment.Center) {
    Text(
      text,
      color = Paper,
      fontSize = 42.sp,
      lineHeight = 60.sp,
      textAlign = TextAlign.Center,
    )
  }
}

@Composable
private fun ImageItem(image: androidx.compose.ui.graphics.ImageBitmap?) {
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    if (image != null) {
      Image(
        bitmap = image,
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = Modifier.fillMaxSize().padding(24.dp),
      )
    } else {
      Text("Photo", color = Muted, fontSize = 20.sp)
    }
  }
}

@Composable
private fun AudioItem(
  entry: HistoryStore.Entry,
  item: HistoryStore.StoredItem,
) {
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
      Text("Voice message", color = Muted, fontSize = 18.sp)
      Spacer(Modifier.height(18.dp))
      Text(formatDuration(item.durationMs), color = Paper, fontSize = 64.sp)
      Spacer(Modifier.height(10.dp))
      Text("from ${entry.fromName}", color = Muted, fontSize = 18.sp)
    }
  }
}

private fun formatDuration(ms: Long): String {
  val seconds = (ms / 1000).coerceAtLeast(0)
  return "%d:%02d".format(seconds / 60, seconds % 60)
}

private suspend fun runTimer(
  totalMs: Long,
  paused: () -> Boolean,
  skip: () -> Int,
  setProgress: (Float) -> Unit,
) {
  var elapsed = 0L
  val startSkip = skip()
  while (elapsed < totalMs) {
    delay(50)
    if (skip() != startSkip) return
    if (paused()) continue
    elapsed += 50
    setProgress((elapsed.toFloat() / totalMs).coerceIn(0f, 1f))
  }
}

private suspend fun playAudio(
  cacheDir: File,
  entryId: String,
  position: Int,
  history: HistoryStore,
  item: HistoryStore.StoredItem,
  player: ExoPlayer,
  paused: () -> Boolean,
  skip: () -> Int,
  setProgress: (Float) -> Unit,
) {
  val bytes = history.bytes(item)
  if (bytes == null) {
    android.util.Log.w("tvmsg", "audio file missing for $entryId/$position")
    return
  }
  android.util.Log.i("tvmsg", "audio file ${bytes.size} bytes")
  val file = File(cacheDir, "play-$entryId-$position.bin").apply { writeBytes(bytes) }

  // The sender measured the peak: attenuate loud clips, boost quiet ones. Both
  // keep the message compressed, so nothing is re-encoded for normalisation.
  val gainMb = item.gainMillibel
  android.util.Log.i("tvmsg", "audio ${bytes.size}B gain=${gainMb}mB")
  player.volume = if (gainMb < 0) 10f.pow(gainMb / 2000f).coerceIn(0f, 1f) else 1f

  player.setMediaItem(MediaItem.fromUri(Uri.fromFile(file)))
  player.prepare()

  val sessionId = player.audioSessionId
  val enhancer = if (gainMb > 0 && sessionId != 0) {
    runCatching {
      LoudnessEnhancer(sessionId).apply {
        setTargetGain(gainMb)
        enabled = true
      }
    }.getOrNull()
  } else {
    null
  }
  player.play()

  val startSkip = skip()
  while (true) {
    if (skip() != startSkip) break
    if (paused()) player.pause() else if (player.playbackState == Player.STATE_READY) player.play()

    val state = player.playbackState
    if (state == Player.STATE_ENDED || state == Player.STATE_IDLE) break

    val duration = player.duration
    if (duration > 0) setProgress((player.currentPosition.toFloat() / duration).coerceIn(0f, 1f))
    delay(100)
  }
  player.stop()
  player.volume = 1f
  runCatching { enhancer?.release() }
  file.delete()
}