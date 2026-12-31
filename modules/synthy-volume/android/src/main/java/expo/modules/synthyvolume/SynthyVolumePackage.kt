package expo.modules.synthyvolume

import android.app.Activity
import android.content.Context
import android.media.AudioManager
import android.view.KeyEvent
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityHandler

class SynthyVolumePackage : Package {
  override fun createReactActivityHandlers(activityContext: Context): List<ReactActivityHandler> {
    val activity = activityContext as? Activity ?: return emptyList()
    return listOf(object : ReactActivityHandler {
      private val keys = VolumeButtons<Binding>()

      private fun handle(event: KeyEvent) =
        keys.handle(event.keyCode, event.action, event.repeatCount, event.eventTime, {
          if (!activity.hasWindowFocus() || activity.getSystemService(AudioManager::class.java)?.mode != AudioManager.MODE_NORMAL) null
          else activeVolume.get()
        }, Binding::send)

      override fun onKeyDown(keyCode: Int, event: KeyEvent?) = event != null && handle(event)
      override fun onKeyUp(keyCode: Int, event: KeyEvent) = handle(event)
    })
  }
}

/** Capture a whole press. Repeats must never follow a transfer to another player. */
internal class VolumeButtons<T : Any> {
  private class Press<T>(val route: T, var at: Long, var cancelled: Boolean = false)
  private val down = arrayOfNulls<Press<T>>(2)

  fun handle(code: Int, action: Int, repeat: Int, time: Long, route: () -> T?, send: (T, Int) -> Unit): Boolean {
    val slot = when (code) {
      KeyEvent.KEYCODE_VOLUME_DOWN -> 0
      KeyEvent.KEYCODE_VOLUME_UP -> 1
      else -> return false
    }
    val press = down[slot]
    if (action == KeyEvent.ACTION_UP) {
      down[slot] = null
      return press != null
    }
    if (action != KeyEvent.ACTION_DOWN) return false
    val current = route()
    if (repeat == 0) {
      down[slot] = current?.let { Press(it, time) }
      if (current == null) return false
    } else {
      if (press == null) return false
      if (current !== press.route) press.cancelled = true
      if (press.cancelled || current == null || time - press.at < 110) return true
      press.at = time
    }
    send(current, if (slot == 1) 1 else -1)
    return true
  }
}
