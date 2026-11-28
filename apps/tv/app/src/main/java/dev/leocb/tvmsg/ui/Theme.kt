package dev.leocb.tvmsg.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Ink = Color(0xFF0B0B0E)
val Panel = Color(0xFF121218)
val Line = Color(0xFF23232C)
val Paper = Color(0xFFECE9E2)
val Muted = Color(0xFF8B8B96)
val Accent = Color(0xFFE2B062)
val Ok = Color(0xFF6EC08B)

private val Dark = darkColorScheme(
  primary = Accent,
  onPrimary = Color(0xFF16130C),
  background = Ink,
  onBackground = Paper,
  surface = Panel,
  onSurface = Paper,
  surfaceVariant = Color(0xFF181820),
  onSurfaceVariant = Muted,
  outline = Line,
)

@Composable
fun TvMsgTheme(content: @Composable () -> Unit) {
  MaterialTheme(colorScheme = Dark, content = content)
}