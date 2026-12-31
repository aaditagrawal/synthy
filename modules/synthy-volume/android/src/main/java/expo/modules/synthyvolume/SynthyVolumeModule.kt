package expo.modules.synthyvolume

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicReference

/** The activity never waits for JS to decide if a key should be consumed. */
internal class Binding(val route: String, val owner: SynthyVolumeModule) {
  fun send(direction: Int) {
    owner.sendEvent("volumeKey", mapOf(
      "route" to route, "direction" to direction, "expiresAt" to System.currentTimeMillis() + 1_000
    ))
  }
}

internal val activeVolume = AtomicReference<Binding?>()

class SynthyVolumeModule : Module() {
  private fun clear() {
    val current = activeVolume.get()
    if (current?.owner === this) activeVolume.compareAndSet(current, null)
  }

  override fun definition() = ModuleDefinition {
    Name("SynthyVolume")
    Events("volumeKey")
    Function("setRoute") { route: String? ->
      if (route.isNullOrEmpty()) clear()
      else activeVolume.set(Binding(route, this@SynthyVolumeModule))
    }
    OnDestroy { clear() }
  }
}
