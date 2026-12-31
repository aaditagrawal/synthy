package expo.modules.synthyvolume

import android.view.KeyEvent.*
import org.junit.Assert.*
import org.junit.Test

class VolumeButtonsTest {
  @Test fun newOwnerCannotInheritAHeldKeyOrARepeatFromLocalPlayback() {
    val keys = VolumeButtons<Any>()
    var active: Any? = null
    val sent = mutableListOf<Int>()
    fun key(code: Int, repeat: Int = 0, time: Long = 0, action: Int = ACTION_DOWN) =
      keys.handle(code, action, repeat, time, { active }) { _, level -> sent += level }
    assertFalse(key(KEYCODE_VOLUME_DOWN))
    active = Any()
    assertFalse(key(KEYCODE_VOLUME_DOWN, 1, 160))
    assertFalse(key(KEYCODE_VOLUME_DOWN, action = ACTION_UP))
    assertFalse(key(KEYCODE_MEDIA_NEXT))
    assertFalse(key(KEYCODE_VOLUME_MUTE))
    assertTrue(key(KEYCODE_VOLUME_UP))
    assertTrue(key(KEYCODE_VOLUME_UP, 1, 50))
    assertTrue(key(KEYCODE_VOLUME_UP, 2, 140))
    active = Any()
    assertTrue(key(KEYCODE_VOLUME_UP, 3, 300))
    assertTrue(key(KEYCODE_VOLUME_UP, action = ACTION_UP))
    assertTrue(key(KEYCODE_VOLUME_DOWN))
    active = null
    assertTrue(key(KEYCODE_VOLUME_DOWN, action = ACTION_UP))
    assertEquals(listOf(1, 1, -1), sent)
  }
}
