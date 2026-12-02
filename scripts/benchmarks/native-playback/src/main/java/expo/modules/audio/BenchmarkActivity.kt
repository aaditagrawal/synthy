package expo.modules.audio

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DataSpec
import android.net.Uri
import java.net.URL
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import org.json.JSONObject
import java.io.File

/** Test fixture only. Records decoder READY, not speaker latency or React rendering. */
@UnstableApi
class BenchmarkActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var player: ExoPlayer? = null
  private var pending: (() -> Unit)? = null
  private var target = 0L
  private var started = 0L
  private var operation = ""
  private var step = 0
  private var completed = false
  private var candidate = false
  private var trial = 0
  private val results = JSONObject()
  private val watchdog = Runnable { complete("timeout-$operation") }
  private val ready = Runnable {
    if (player?.playbackState == Player.STATE_READY) {
      val callback = pending ?: return@Runnable
      if (player?.isCurrentMediaItemSeekable != true || kotlin.math.abs((player?.currentPosition ?: 0L) - target) > 1000L) {
        complete("invalid-seek-$operation"); return@Runnable
      }
      pending = null
      results.put(operation, (SystemClock.elapsedRealtimeNanos() - started) / 1_000_000.0)
      results.put(operation + "PositionMs", player?.currentPosition)
      results.put(operation + "DurationMs", player?.duration)
      results.put(operation + "Seekable", player?.isCurrentMediaItemSeekable)
      results.put(operation + "BufferedMs", player?.bufferedPosition)
      handler.postDelayed({ callback() }, 500)
    }
  }

  override fun onCreate(bundle: Bundle?) {
    super.onCreate(bundle)
    if (intent.getStringExtra("mode") == "contracts") { contracts(); return }
    candidate = intent.getStringExtra("mode") == "candidate"
    trial = intent.getIntExtra("trial", 0)
    handler.postDelayed(watchdog, 120_000)
    open(false)
  }

  private fun open(restart: Boolean) {
    player?.release()
    target = 0L
    val factory = if (candidate) RillPlaybackCache.factory(this) else DefaultDataSource.Factory(this)
    if (candidate && !restart) RillPlaybackCache.clear()
    val builder = ExoPlayer.Builder(this).setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(factory))
    if (candidate) builder.setLoadControl(DefaultLoadControl.Builder()
      .setBufferDurationsMs(15000, 30000, 500, 1000).setBackBuffer(15000, true).build())
    player = builder.build().also { p ->
      p.addListener(object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_READY) handler.post(ready) }
        override fun onPlayerError(error: PlaybackException) { complete("player-error-${error.errorCode}") }
      })
      operation = if (restart) "restartMs" else "startupMs"
      started = SystemClock.elapsedRealtimeNanos()
      pending = if (restart) ({ complete(null) }) else ({ seek(60_000, "coldSeekMs") })
      // Loopback fixture proxy only, with fake credential fields to exercise key stability.
      p.setMediaItem(MediaItem.fromUri("http://127.0.0.1:47891/media?u=fixture&t=${if (restart) "rotated" else "initial"}&s=test&id=fixture&format=raw"))
      p.prepare(); p.play()
    }
  }

  private fun seek(position: Long, name: String) {
    operation = name
    target = position
    started = SystemClock.elapsedRealtimeNanos()
    pending = {
      step++
      when (step) {
        1 -> seek(15_000, "backSeekMs")
        2 -> seek(60_000, "repeatSeekMs")
        3 -> seek(60_000, "nearBackSeekMs")
        else -> open(true)
      }
    }
    player?.seekTo(position)
    handler.post(ready)
  }

  private fun contracts() {
    Thread {
      try {
        val factory = RillPlaybackCache.factory(this)
        RillPlaybackCache.clear()
        val base = "http://127.0.0.1:47891/media?u=cache-user-a&t=private-initial&s=private-salt&id=fixture&format=raw"
        fun read(uri: String) {
          val source = factory.createDataSource()
          try {
            source.open(DataSpec.Builder().setUri(Uri.parse(uri)).setLength(131072).build())
            val bytes = ByteArray(8192); var total = 0
            while (total < 131072) {
              val count = source.read(bytes, 0, minOf(bytes.size, 131072 - total))
              check(count > 0); total += count
            }
          } finally { source.close() }
        }
        fun requests() = JSONObject(URL("http://127.0.0.1:47891/stats").readText()).getInt("requests")
        read(base); var count = requests()
        read(base.replace("private-initial", "private-rotated").replace("private-salt", "new-salt"))
        check(requests() == count); results.put("saltRotationReusesBytes", true)
        read(base.replace("cache-user-a", "cache-user-b")); check(requests() > count); count = requests()
        results.put("accountsIsolated", true)
        read(base.replace("format=raw", "format=mp3")); check(requests() > count); count = requests()
        results.put("qualityIsolated", true)
        read(base + "&timeOffset=60"); check(requests() > count)
        results.put("offsetIsolated", true)
        val cacheDir = File(cacheDir, "rill-playback-v1")
        val index = File(cacheDir, "cached_content_index.exi").readBytes().toString(Charsets.ISO_8859_1)
        for (secret in listOf("http://", "private-initial", "private-salt", "cache-user-a")) check(!index.contains(secret))
        results.put("indexHasNoUrlsOrCredentials", true)
        val before = cacheDir.walkTopDown().filter { it.isFile && it.name.endsWith(".v3.exo") }.sumOf { it.length() }
        val local = File(filesDir, "local.flac"); local.writeBytes(ByteArray(131072))
        read(local.toURI().toString())
        val after = cacheDir.walkTopDown().filter { it.isFile && it.name.endsWith(".v3.exo") }.sumOf { it.length() }
        check(before > 0 && before == after); results.put("localFilesBypassCache", true)
        var redirectFailed = false
        try { read("http://127.0.0.1:47891/redirect?u=fake&t=fake&s=fake") }
        catch (_: Exception) { redirectFailed = true }
        check(redirectFailed)
        val targets = JSONObject(URL("http://127.0.0.1:47891/stats").readText()).getInt("targets")
        check(targets == 0); results.put("redirectNeverFollowed", true)
        RillPlaybackCache.clear()
        check(cacheDir.walkTopDown().none { it.isFile && it.name.endsWith(".v3.exo") })
        results.put("explicitClearRemovesAudio", true)
        handler.post { complete(null) }
      } catch (error: Throwable) { handler.post { complete("cache-contract-${error.javaClass.simpleName}-${error.stackTrace.firstOrNull()?.lineNumber}") } }
    }.start()
  }

  private fun complete(error: String?) {
    if (completed) return
    completed = true
    handler.removeCallbacksAndMessages(null)
    player?.release(); player = null
    results.put("mode", if (candidate) "candidate" else "baseline").put("trial", trial)
    if (error != null) results.put("error", error)
    File(filesDir, "result.json").writeText(results.toString())
    finish()
  }

  override fun onDestroy() { handler.removeCallbacksAndMessages(null); player?.release(); super.onDestroy() }
}
