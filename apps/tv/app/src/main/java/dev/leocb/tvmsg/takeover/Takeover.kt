package dev.leocb.tvmsg.takeover

/**
 * The one thing a takeover cannot tell on its own: whether the panel was
 * already on. A sleeping TV runs no process to record it, so Home Assistant,
 * which owns the power state, labels the launch with [WAKE_PARAM].
 */
object Takeover {
  /** Query parameter of the `tvmsg://open` deep link: `1` when HA had to power the set on. */
  const val WAKE_PARAM = "woke"

  /**
   * True when this launch means the set was asleep and HA powered it on.
   * Only an explicit `1` counts: a missing parameter is treated as "already on",
   * so a launch path that predates the flag can never power off a panel
   * somebody is watching.
   */
  fun woken(param: String?): Boolean = param == "1"

  /**
   * True when an audio-focus change should pause the message. Every loss
   * (permanent, transient, duck-only) is negative; every grant, transient
   * included, is positive.
   */
  fun focusLost(change: Int): Boolean = change < 0

  /**
   * Hand the screen back to the app underneath. Audio focus is released first,
   * so that app receives `AUDIOFOCUS_GAIN` while its activity is still paused
   * by our translucent window (not torn down), and then TV Messages closes.
   */
  fun handBack(releaseAudioFocus: () -> Unit, close: () -> Unit) {
    releaseAudioFocus()
    close()
  }
}

/**
 * One takeover, from the launch intent that brought the app to the front until
 * it hands the screen back. Latched once at the first intent: the wake
 * automation repeats the same deep link every 18 s and a retry must not flip
 * the mode from "was asleep" to "was on".
 */
class TakeoverSession(
  /** Home Assistant had to power the set on, so it may power it off again. */
  val woken: Boolean,
  /** Hand the screen back to whatever was showing once the queue drains. */
  val returns: Boolean,
) {
  /** The remote was touched: somebody is here, so the panel stays on. */
  @Volatile var interacted = false
}
