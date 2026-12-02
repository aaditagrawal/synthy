package expo.modules.audio.service

import android.content.Context
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.ParserException
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.Loader
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo
import androidx.media3.session.SessionError
import expo.modules.audio.RillPlaybackCache
import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * Network-layer failures retry inside ExoPlayer, so a dead zone rebuffers with its buffer and
 * position intact instead of failing to IDLE. Server answers (404, 401/403, redirects) and bad
 * media still fail at once, and JS decides what to do next.
 */
@UnstableApi
internal class RillLoadErrorPolicy : DefaultLoadErrorHandlingPolicy() {
  override fun getRetryDelayMsFor(info: LoadErrorInfo): Long {
    if (!isNetworkFailure(info.exception) || info.errorCount > MAX_NETWORK_RETRIES) return C.TIME_UNSET
    return minOf(1_000L shl minOf(info.errorCount - 1, 4), MAX_DELAY_MS)
  }

  // The delay above decides when a network failure becomes fatal, even once the buffer is empty.
  override fun getMinimumLoadableRetryCount(dataType: Int) = Int.MAX_VALUE

  companion object {
    private const val MAX_DELAY_MS = 10_000L
    /** 1, 2, 4, 8, then 10 s: about seven minutes, inside Media3's ten-minute foreground grace. */
    const val MAX_NETWORK_RETRIES = 44
    private val definitive = setOf(
      PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND, PlaybackException.ERROR_CODE_IO_NO_PERMISSION,
      PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE, PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE, PlaybackException.ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED,
    )

    fun isNetworkFailure(error: IOException): Boolean {
      if (error is Loader.UnexpectedLoaderException || error is ParserException) return false
      var cause: Throwable? = error
      while (cause != null) {
        when (cause) {
          is RillStallGuard.StalledException -> return true
          is HttpDataSource.InvalidResponseCodeException -> {
            val code = cause.responseCode
            return code == 408 || code == 429 || (code >= 500 && code != 501)
          }
          is DataSourceException -> if (cause.reason in definitive) return false
          is FileNotFoundException, is SecurityException -> return false
        }
        cause = cause.cause
      }
      return true
    }
  }
}

/**
 * Mobile data can keep a connection open at a few kilobytes per second without a read timeout
 * firing. Measured over time spent inside read (a full buffer pauses reads, which is not a stall),
 * a crawling connection fails with [StalledException]; the load policy then reconnects with a range.
 */
@UnstableApi
internal class RillStallGuard(private val upstream: DataSource) : DataSource by upstream {
  class StalledException : IOException("Stream throughput too low")

  private var readNanos = 0L
  private var windowBytes = 0L

  override fun open(dataSpec: DataSpec): Long {
    readNanos = 0L
    windowBytes = 0L
    return upstream.open(dataSpec)
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    val start = System.nanoTime()
    val read = upstream.read(buffer, offset, length)
    readNanos += System.nanoTime() - start
    if (read > 0) windowBytes += read
    if (readNanos >= WINDOW_NS) {
      val slow = windowBytes < MIN_WINDOW_BYTES
      readNanos = 0L
      windowBytes = 0L
      if (slow) throw StalledException()
    }
    return read
  }

  companion object {
    private const val WINDOW_NS = 8_000_000_000L
    /** 32 KB in 8 s of reading: 32 kbit/s, below any playable stream. */
    private const val MIN_WINDOW_BYTES = 32L * 1024
  }
}

/** Car-visible playback messages: a passing notice while waiting, and a fatal state after giving up. */
@UnstableApi
internal object RillCarNotice {
  private var fatal = false

  fun set(message: String, isFatal: Boolean) = AutoRequests.mainExecutor.execute {
    val session = AudioControlsService.librarySession() ?: return@execute
    if (fatal && (message.isEmpty() || !isFatal)) {
      fatal = false
      session.setPlaybackException(null)
    }
    if (message.isEmpty()) return@execute
    if (isFatal) {
      fatal = true
      session.setPlaybackException(
        PlaybackException(message, null, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED)
      )
    } else {
      session.sendError(SessionError(SessionError.ERROR_IO, message))
    }
  }
}

/** Fully caches upcoming queue items on a low-priority thread, so they survive a dead zone. */
@UnstableApi
internal object RillPrefetcher {
  private const val MAX_ITEMS = 3
  private val executor = Executors.newSingleThreadExecutor { task ->
    Thread(task, "Synthy prefetch").apply { priority = Thread.MIN_PRIORITY }
  }
  @Volatile private var generation = 0
  private var current: Future<*>? = null

  @Synchronized
  fun prefetch(context: Context, urls: List<String>) {
    val gen = ++generation
    current?.cancel(true)
    current = null
    if (urls.isEmpty()) return
    val app = context.applicationContext
    val targets = urls.take(MAX_ITEMS).map(Uri::parse)
    current = executor.submit {
      for (uri in targets) {
        if (gen != generation || Thread.currentThread().isInterrupted) return@submit
        try {
          readThrough(app, uri, gen)
        } catch (_: Exception) {
          // A failed prefetch is retried by the next queue change; playback never depends on it.
          return@submit
        }
      }
    }
  }

  private fun readThrough(context: Context, uri: Uri, gen: Int) {
    if (RillPlaybackCache.isFullyCached(context, uri)) return
    val source = RillPlaybackCache.factory(context).createDataSource()
    val buffer = ByteArray(64 * 1024)
    try {
      source.open(DataSpec.Builder().setUri(uri).setFlags(DataSpec.FLAG_ALLOW_CACHE_FRAGMENTATION).build())
      while (gen == generation && !Thread.currentThread().isInterrupted) {
        if (source.read(buffer, 0, buffer.size) == C.RESULT_END_OF_INPUT) break
      }
    } finally {
      try { source.close() } catch (_: IOException) {}
    }
  }
}
