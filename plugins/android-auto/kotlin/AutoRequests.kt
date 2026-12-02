package expo.modules.audio.service

import android.os.Handler
import android.os.Looper
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession.ControllerInfo
import androidx.media3.session.SessionError
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/** Each car request holds a headless task only until JS has delivered its result. */
@UnstableApi
internal class AutoRequests(private val application: ReactApplication) {
  data class Reply(val json: String, val error: Int)
  private class Request(val owner: ControllerInfo?, val action: String, val config: HeadlessJsTaskConfig) {
    val result: SettableFuture<Reply> = SettableFuture.create()
  }

  private val pending = ConcurrentHashMap<String, Request>()
  private val main = Handler(Looper.getMainLooper())
  private val waiting = mutableListOf<String>()
  private var starting: ReactHost? = null
  private val listener = object : ReactInstanceEventListener {
    override fun onReactContextInitialized(context: ReactContext) {
      stopWaiting()
      val ids = waiting.toList()
      waiting.clear()
      ids.forEach { dispatch(it, context) }
    }
  }

  init { active = this }

  fun request(owner: ControllerInfo?, action: String, value: String = "", offset: Int = 0, limit: Int = 1,
              voice: Map<String, String> = emptyMap()): ListenableFuture<Reply> {
    // A slow Prepare must not invoke Media3's deferred Play after a newer selection or Stop.
    if (action in supersedingActions) {
      pending.forEach { (id, request) ->
        if (request.action == "play" || request.action == "select" || request.action == "selectSearch") {
          pending.remove(id)?.result?.cancel(false)
        }
      }
    }
    if (pending.size >= 64 || value.length > 8192) {
      return Futures.immediateFuture(Reply("[]", SessionError.ERROR_BAD_VALUE))
    }
    val id = sequence.incrementAndGet().toString()
    val data = Arguments.createMap().apply {
      putString("requestId", id)
      putString("action", action)
      putString("value", value)
      putInt("offset", offset)
      putInt("limit", limit)
      if (voice.isNotEmpty()) putMap("voice", Arguments.createMap().apply {
        voice.forEach { (key, field) -> putString(key, field) }
      })
    }
    val timeoutMs = if (action in libraryActions) 9_000L else 20_000L
    val request = Request(owner, action, HeadlessJsTaskConfig("BeatlyAndroidAuto", data, timeoutMs, true))
    pending[id] = request
    val timeout = Runnable { finish(id, "[]", SessionError.ERROR_IO) }
    main.postDelayed(timeout, timeoutMs)
    request.result.addListener({
      pending.remove(id)
      waiting.remove(id)
      if (waiting.isEmpty()) stopWaiting()
      main.removeCallbacks(timeout)
    }, mainExecutor)
    try {
      val host = checkNotNull(application.reactHost)
      val context = host.currentReactContext
      if (context != null && starting == null) {
        dispatch(id, context)
      } else {
        waiting.add(id)
        if (starting == null) {
          starting = host
          host.addReactInstanceEventListener(listener)
          host.start()
        }
      }
    } catch (_: Exception) {
      finish(id, "[]", SessionError.ERROR_IO)
    }
    return request.result
  }

  private fun dispatch(id: String, context: ReactContext) {
    val request = pending[id] ?: return
    try {
      HeadlessJsTaskContext.getInstance(context).startTask(request.config)
    } catch (_: Exception) {
      finish(id, "[]", SessionError.ERROR_IO)
    }
  }

  private fun stopWaiting() {
    starting?.removeReactInstanceEventListener(listener)
    starting = null
  }

  fun disconnect(owner: ControllerInfo) {
    pending.forEach { (id, request) ->
      if (request.owner == owner) finish(id, "[]", SessionError.ERROR_SESSION_DISCONNECTED)
    }
  }

  fun close() {
    if (active === this) active = null
    stopWaiting()
    waiting.clear()
    pending.keys.toList().forEach { finish(it, "[]", SessionError.ERROR_SESSION_DISCONNECTED) }
  }

  private fun finish(id: String, json: String, error: Int) {
    pending.remove(id)?.result?.set(Reply(json, error))
  }

  companion object {
    private val libraryActions = setOf("browse", "item", "search", "searchCount", "resumeItem")
    private val supersedingActions = setOf("select", "selectSearch", "stop", "pause", "next", "previous")
    private val sequence = AtomicLong()
    private val handler = Handler(Looper.getMainLooper())
    val mainExecutor = java.util.concurrent.Executor { task ->
      if (Looper.myLooper() == Looper.getMainLooper()) task.run() else handler.post(task)
    }
    @Volatile private var active: AutoRequests? = null
    fun preparing() = active?.pending?.values?.any { it.action == "select" || it.action == "selectSearch" } == true
    fun isPending(id: String) = active?.pending?.containsKey(id) == true
    fun complete(id: String, json: String, error: Int) { active?.finish(id, json, error) }
  }
}
