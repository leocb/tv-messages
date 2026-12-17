package dev.leocb.tvmsg

import android.app.Application
import android.content.Context
import android.os.Build
import dev.leocb.tvmsg.data.DeviceStore
import dev.leocb.tvmsg.data.HistoryStore
import dev.leocb.tvmsg.sync.SyncEngine
import dev.leocb.tvmsg.takeover.Takeover
import dev.leocb.tvmsg.takeover.TakeoverAudio
import dev.leocb.tvmsg.takeover.TakeoverSession
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow

class TvMsgApp : Application() {
  lateinit var graph: AppGraph
    private set

  override fun onCreate() {
    super.onCreate()
    graph = AppGraph(this)
    graph.refreshHistory()
  }
}

class AppGraph(private val context: Context) {
  val store = DeviceStore(context)
  val history = HistoryStore(context)
  val sync = SyncEngine(store, history)

  val messages = MutableStateFlow<List<HistoryStore.Entry>>(emptyList())
  val incoming = MutableSharedFlow<HistoryStore.Entry>(extraBufferCapacity = 16)
  /** Set when the player should open on the newest message (notification / helper). */
  val showNewest = MutableStateFlow(false)

  /**
   * True while another app holds audio focus over us, so the message player
   * pauses until focus comes back. Owned by the activity rather than the player:
   * the app window is translucent (the film underneath must stay alive), so
   * audio focus is what keeps that film quiet from the moment we cover it.
   */
  val audioFocusLost = MutableStateFlow(false)

  /**
   * Transient focus for the whole visible app: whatever was playing pauses when
   * TV Messages comes on screen and resumes when it leaves.
   */
  val audio = TakeoverAudio(context) { change ->
    audioFocusLost.value = Takeover.focusLost(change)
  }

  fun releaseAudioFocus() {
    audio.abandon()
    audioFocusLost.value = false
  }

  /**
   * The takeover in progress, when the app was brought forward for a message.
   * A launcher start leaves it null: reading history never powers the TV off
   * and never closes itself.
   */
  @Volatile var session: TakeoverSession? = null

  /** The activity is resumed, so a deep link finds a previous app to return to. */
  @Volatile var inForeground = false

  /**
   * The inbox has been read at least once in this session. Until then an empty
   * queue means "not fetched yet", not "nothing to show".
   */
  @Volatile var polled = false

  fun refreshHistory() {
    messages.value = history.all()
  }

  fun deviceName(): String =
    Build.MODEL?.replace('_', ' ')?.takeIf { it.isNotBlank() } ?: "TV"
}