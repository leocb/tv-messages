package dev.leocb.tvmsg.takeover

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pins when a takeover powers the panel off again and when it gives the screen
 * back, so a later refactor cannot silently leave a TV on all night or close
 * itself instead of returning to the film that was playing.
 */
class TakeoverTest {
  @Test
  fun `only the explicit flag means the set had to be woken`() {
    assertTrue(Takeover.woken("1"))
    assertFalse(Takeover.woken("0"))
    // A launch path that predates the flag must never power off a panel
    // somebody is watching.
    assertFalse(Takeover.woken(null))
  }

  @Test
  fun `countdown starts when the queue drains, not when the panel wakes`() {
    val timer = SleepTimer(60_000)
    // The inbox is still being fetched: an empty queue is not "drained".
    assertFalse(timer.shouldSleep(now = 0, drained = false, interacted = false))
    assertFalse(timer.shouldSleep(now = 5_000, drained = true, interacted = false))
    assertFalse(timer.shouldSleep(now = 64_999, drained = true, interacted = false))
    assertTrue(timer.shouldSleep(now = 65_000, drained = true, interacted = false))
  }

  @Test
  fun `a message arriving mid-countdown restarts it`() {
    val timer = SleepTimer(60_000)
    timer.shouldSleep(now = 0, drained = true, interacted = false)
    assertFalse(timer.shouldSleep(now = 59_000, drained = true, interacted = false))

    // A new message is not drained, so the countdown is re-armed when it ends.
    assertFalse(timer.shouldSleep(now = 59_000, drained = false, interacted = false))
    assertFalse(timer.shouldSleep(now = 118_999, drained = true, interacted = false))
    assertFalse(timer.shouldSleep(now = 178_998, drained = true, interacted = false))
    assertTrue(timer.shouldSleep(now = 178_999, drained = true, interacted = false))
  }

  @Test
  fun `any remote input keeps the panel on`() {
    val timer = SleepTimer(60_000)
    assertFalse(timer.shouldSleep(now = 0, drained = true, interacted = false))
    assertFalse(timer.shouldSleep(now = 61_000, drained = true, interacted = true))
    assertFalse(timer.shouldSleep(now = 600_000, drained = true, interacted = true))
  }

  @Test
  fun `any focus loss pauses the message and any grant resumes it`() {
    // AudioManager's focus losses are negative, its gains positive.
    assertTrue(Takeover.focusLost(-1))
    assertTrue(Takeover.focusLost(-2))
    assertTrue(Takeover.focusLost(-3))
    assertFalse(Takeover.focusLost(1))
    assertFalse(Takeover.focusLost(2))
    assertFalse(Takeover.focusLost(3))
  }

  @Test
  fun `handing the screen back releases audio focus before closing`() {
    // The film underneath is only paused, never stopped: it must get focus
    // back before our activity goes away, so it resumes in place.
    val steps = mutableListOf<String>()
    Takeover.handBack(
      releaseAudioFocus = { steps += "release" },
      close = { steps += "close" },
    )
    assertEquals(listOf("release", "close"), steps)
  }
}
