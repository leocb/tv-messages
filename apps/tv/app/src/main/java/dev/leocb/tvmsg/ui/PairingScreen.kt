package dev.leocb.tvmsg.ui

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import dev.leocb.tvmsg.AppGraph
import dev.leocb.tvmsg.data.DeviceStore
import dev.leocb.tvmsg.net.RelayClient
import dev.leocb.tvmsg.proto.B64
import dev.leocb.tvmsg.proto.Protocol
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.net.URLEncoder

/**
 * The TV side of pairing: it holds the room, shows the code, and approves with
 * the remote. The six digits load only after the phone joins, so a photographed
 * QR alone is not enough to pair.
 */
@Composable
fun PairingScreen(graph: AppGraph, relay: String, onPaired: () -> Unit) {
  val scope = rememberCoroutineScope()
  val identity = remember { graph.store.identity }
  val deviceIdentity = remember { graph.store.deviceIdentity }
  val tvId = deviceIdentity.id
  val token = deviceIdentity.token
  val tvName = remember { graph.deviceName() }

  var room by remember { mutableStateOf<String?>(null) }
  var phoneName by remember { mutableStateOf<String?>(null) }
  var code by remember { mutableStateOf("") }
  var confirmed by remember { mutableStateOf(false) }
  var busy by remember { mutableStateOf(false) }
  var attempt by remember { mutableIntStateOf(0) }
  var error by remember { mutableStateOf<String?>(null) }
  var focused by remember { mutableStateOf(false) }
  val confirmFocus = remember { FocusRequester() }

  LaunchedEffect(attempt) {
    room = null
    phoneName = null
    code = ""
    confirmed = false
    while (true) {
      try {
        val created = RelayClient(relay).createRoom(
          name = tvName,
          publicKey = identity.publicB64(),
          tokenHash = Protocol.sha256Hex(token.toByteArray()),
          tvId = tvId,
        )
        room = created.getString("room")
        error = null
        break
      } catch (throwable: Throwable) {
        android.util.Log.w("tvmsg", "room create failed", throwable)
        error = "No connection. Retrying…"
        delay(15_000)
      }
    }
  }

  LaunchedEffect(room) {
    val current = room ?: return@LaunchedEffect
    while (true) {
      try {
        val status = RelayClient(relay).roomStatus(current)
        val phone = status.optJSONObject("phone")
        if (phone != null) {
          code = Protocol.pairingCode(
            tvId = tvId,
            tvPublic = identity.publicRaw,
            phoneId = phone.getString("id"),
            phonePublic = B64.decode(phone.getString("pub_key")),
            room = current,
          )
          phoneName = phone.optString("name", "Phone")
          if (status.optString("status") == "confirmed") confirmed = true
        }
      } catch (throwable: Throwable) {
        android.util.Log.w("tvmsg", "room poll failed", throwable)
        // A 404 means this room is gone; start a fresh one so the QR on screen
        // is never stale.
        if (throwable is dev.leocb.tvmsg.net.RelayException && throwable.status == 404) {
          attempt += 1
          break
        }
      }
      delay(1500)
    }
  }

  // TV remotes have no pointer: focus has to be put on the confirm button once
  // it becomes actionable, or the D-pad has nowhere to go.
  LaunchedEffect(phoneName, confirmed) {
    if (phoneName != null && confirmed) runCatching { confirmFocus.requestFocus() }
  }

  fun approve() {
    val current = room ?: return
    busy = true
    scope.launch {
      try {
        val client = RelayClient(relay, token)
        val status = client.roomStatus(current)
        val phone = status.optJSONObject("phone") ?: throw IllegalStateException("No phone in this room")
        client.approve(current)

        val authKey = Protocol.deriveAuthKey(identity, B64.decode(phone.getString("pub_key")))
        val phoneId = phone.getString("id")
        val existing = graph.store.pairing
        // Pairing adds a phone; it must not discard the ones already trusted.
        val peers = existing?.peers?.filterNot { it.deviceId == phoneId }?.toMutableList()
          ?: mutableListOf()
        peers.add(
          DeviceStore.Peer(
            deviceId = phoneId,
            name = phone.optString("name", "Phone"),
            authKey = B64.encode(authKey),
            lastSeq = 0,
          ),
        )
        graph.store.pairing = DeviceStore.Pairing(
          deviceId = tvId,
          token = token,
          name = tvName,
          relay = relay,
          peers = peers,
          pairedAt = existing?.pairedAt ?: System.currentTimeMillis(),
        )
        onPaired()
      } catch (throwable: Throwable) {
        android.util.Log.w("tvmsg", "approve failed", throwable)
        error = "Couldn't pair with this phone. Try again."
      } finally {
        busy = false
      }
    }
  }

  val payload = room?.let {
    "tvmsg://pair?v=1&id=$tvId&pk=${identity.publicB64()}&room=$it" +
      "&relay=${URLEncoder.encode(relay, "UTF-8")}&n=${URLEncoder.encode(tvName, "UTF-8")}"
  }
  val qr = remember(payload) { payload?.let { qrBitmap(it, 560) } }

  Row(
    modifier = Modifier.fillMaxSize().background(Ink).padding(48.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(56.dp),
  ) {
    if (qr != null) {
      Image(
        bitmap = qr.asImageBitmap(),
        contentDescription = "Pairing code",
        modifier = Modifier
          .fillMaxHeight(0.92f)
          .aspectRatio(1f)
          .clip(RoundedCornerShape(20.dp))
          .background(Color.White)
          .padding(18.dp),
      )
    } else {
      Box(
        modifier = Modifier.fillMaxHeight(0.92f).aspectRatio(1f)
          .clip(RoundedCornerShape(20.dp)).background(Panel),
        contentAlignment = Alignment.Center,
      ) { CircularProgressIndicator(color = Accent) }
    }

    Column(modifier = Modifier.weight(1f)) {
      Text("TV Messages", color = Paper, fontSize = 40.sp, fontWeight = FontWeight.SemiBold)
      Spacer(Modifier.height(12.dp))
      Text("Scan this code with your phone.", color = Muted, fontSize = 20.sp, lineHeight = 30.sp)
      Spacer(Modifier.height(36.dp))

      val name = phoneName
      if (name == null) {
        Text("Waiting for a phone…", color = Muted, fontSize = 20.sp)
      } else {
        Text(name, color = Paper, fontSize = 24.sp)
        Text("The phone shows the same six digits:", color = Muted, fontSize = 18.sp)
        Text(code.chunked(3).joinToString(" "), color = Accent, fontSize = 60.sp, letterSpacing = 8.sp)
      }

      Spacer(Modifier.height(32.dp))
      Button(
        onClick = { approve() },
        enabled = name != null && confirmed && !busy,
        colors = ButtonDefaults.buttonColors(containerColor = Accent, contentColor = Color(0xFF16130C)),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
          .focusRequester(confirmFocus)
          .onFocusChanged { focused = it.isFocused }
          .border(if (focused) 3.dp else 0.dp, Paper, RoundedCornerShape(12.dp)),
      ) {
        Text(
          if (busy) "Pairing…" else "Confirm with remote",
          fontSize = 18.sp,
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
        )
      }

      if (name != null && !confirmed) {
        Spacer(Modifier.height(12.dp))
        Text("Confirm the code on the phone first.", color = Muted, fontSize = 16.sp)
      }
      val message = error
      if (message != null) {
        Spacer(Modifier.height(16.dp))
        Text(message, color = Color(0xFFD9776B), fontSize = 16.sp)
      }
    }
  }
}

fun qrBitmap(text: String, size: Int): Bitmap {
  val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
  val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
  for (y in 0 until size) {
    for (x in 0 until size) {
      bitmap.setPixel(x, y, if (matrix.get(x, y)) android.graphics.Color.BLACK else android.graphics.Color.WHITE)
    }
  }
  return bitmap
}