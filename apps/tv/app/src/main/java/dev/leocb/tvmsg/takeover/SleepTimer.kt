package dev.leocb.tvmsg.takeover

/**
 * Grace period of a woken takeover. It starts when the queue drains, not when
 * the panel wakes: a five-minute voice message must not be cut short, and an
 * empty queue at launch (the inbox is fetched a few seconds later) must not
 * start the countdown before anything was shown.
 *
 * Framework-free so the rule can be run as a plain JVM test.
 */
class SleepTimer(private val idleMs: Long) {
  private var drainedAt: Long? = null

  /**
   * @param drained every message in the queue has been played.
   * @param interacted the remote was touched during the session; any input
   *   keeps the panel on, so the countdown stays dead.
   * @return true when the panel should be powered off now.
   */
  fun shouldSleep(now: Long, drained: Boolean, interacted: Boolean): Boolean {
    if (interacted) return false
    if (!drained) {
      drainedAt = null
      return false
    }
    val start = drainedAt ?: run {
      drainedAt = now
      now
    }
    return now - start >= idleMs
  }
}
