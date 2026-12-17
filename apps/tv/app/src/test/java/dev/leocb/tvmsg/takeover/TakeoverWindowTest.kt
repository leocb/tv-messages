package dev.leocb.tvmsg.takeover

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.regex.Pattern

/**
 * Pins the window shape that lets an awake takeover hand playback back from
 * the exact spot. If the activity window is opaque, Android stops the video app
 * underneath; an app that tears its player down in onStop (Disney+ does) comes
 * back to its detail page with a Resume button instead of continuing. A
 * translucent window keeps the app paused, never stopped, and every screen
 * paints its own opaque background. Translucent activities cannot request a
 * fixed orientation on Android 8, so the manifest must not set one.
 */
class TakeoverWindowTest {
  @Test
  fun `takeover window is translucent so the app underneath is not stopped`() {
    val themes = find("apps/tv/app/src/main/res/values/themes.xml").readText()
    val translucent = Pattern.compile(
      """<item\s+name="android:windowIsTranslucent"\s*>\s*true\s*</item>""",
    )
    assertTrue(
      "Theme.TvMsg must set android:windowIsTranslucent to true",
      translucent.matcher(themes).find(),
    )
  }

  @Test
  fun `translucent activity does not request a fixed orientation`() {
    val manifest = find("apps/tv/app/src/main/AndroidManifest.xml").readText()
    assertFalse(
      "A translucent activity must not request android:screenOrientation",
      manifest.contains("android:screenOrientation"),
    )
  }

  private fun find(relativePath: String): File {
    var directory: File? = File(".").absoluteFile
    repeat(6) {
      val candidate = File(directory, relativePath)
      if (candidate.exists()) return candidate
      directory = directory?.parentFile
    }
    throw IllegalStateException("$relativePath not found from ${File(".").absolutePath}")
  }
}
