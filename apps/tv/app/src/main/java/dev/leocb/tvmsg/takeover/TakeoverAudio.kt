package dev.leocb.tvmsg.takeover

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper

/**
 * Takes the sound away from whatever else is playing while a message is on
 * screen, and gives it back when the player closes.
 *
 * The gain type is what decides pause versus duck: `AUDIOFOCUS_GAIN_TRANSIENT`
 * makes the other app pause and resume on `AUDIOFOCUS_GAIN`, while the
 * `MAY_DUCK` variant would only turn it down. Android cannot pause another app
 * directly — one that never asked for audio focus cannot be silenced.
 *
 * ExoPlayer is configured with `handleAudioFocus = false`; this class owns the
 * request for the whole player, so a text or image message pauses the film too.
 */
class TakeoverAudio(
  context: Context,
  private val onFocusChange: (Int) -> Unit,
) : AudioManager.OnAudioFocusChangeListener {
  private val manager = context.getSystemService(AudioManager::class.java)
  private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    .setAudioAttributes(
      AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build(),
    )
    .setOnAudioFocusChangeListener(this, Handler(Looper.getMainLooper()))
    .build()

  fun request() {
    manager?.requestAudioFocus(request)
  }

  fun abandon() {
    manager?.abandonAudioFocusRequest(request)
  }

  override fun onAudioFocusChange(focusChange: Int) = onFocusChange(focusChange)
}
