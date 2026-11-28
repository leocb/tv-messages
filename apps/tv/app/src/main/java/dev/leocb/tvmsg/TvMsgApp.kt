package dev.leocb.tvmsg

import android.app.Application
import android.content.Context
import android.os.Build
import dev.leocb.tvmsg.data.DeviceStore
import dev.leocb.tvmsg.data.HistoryStore
import dev.leocb.tvmsg.sync.SyncEngine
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

  /** True when this session was started for a message, so it may power the TV off again. */
  @Volatile var wokeForMessage = false

  /** elapsedRealtime of the last remote input. */
  @Volatile var lastInputAt = 0L

  fun refreshHistory() {
    messages.value = history.all()
  }

  fun deviceName(): String =
    Build.MODEL?.replace('_', ' ')?.takeIf { it.isNotBlank() } ?: "TV"
}