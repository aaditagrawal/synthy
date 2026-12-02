package expo.modules.audio.service

import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.ForwardingTimeline

/** Transcode restarts have their own native zero. Car controllers use the original song timeline. */
@UnstableApi
internal data class AutoTimeline(val windowUid: Any, val offsetMs: Long, val durationMs: Long, val canSeek: Boolean) {
  fun position(nativeMs: Long) = if (nativeMs == C.TIME_UNSET) nativeMs else nativeMs + offsetMs
  fun duration(nativeMs: Long) = if (durationMs > 0) durationMs else position(nativeMs)

  fun position(info: Player.PositionInfo): Player.PositionInfo {
    if (info.windowUid != windowUid || offsetMs == 0L) return info
    return Player.PositionInfo(info.windowUid, info.mediaItemIndex, info.mediaItem, info.periodUid,
      info.periodIndex, position(info.positionMs), position(info.contentPositionMs), info.adGroupIndex, info.adIndexInAdGroup)
  }

  fun adapt(original: Timeline): Timeline = object : ForwardingTimeline(original) {
    private val periodWindow = Timeline.Window()

    override fun getWindow(index: Int, window: Timeline.Window, projectionUs: Long): Timeline.Window {
      super.getWindow(index, window, projectionUs)
      if (window.uid == windowUid) {
        window.durationUs = durationUs(window.durationUs)
        window.isSeekable = canSeek
      }
      return window
    }

    override fun getPeriod(index: Int, period: Timeline.Period, setIds: Boolean): Timeline.Period {
      super.getPeriod(index, period, setIds)
      original.getWindow(period.windowIndex, periodWindow)
      if (periodWindow.uid == windowUid && periodWindow.firstPeriodIndex == periodWindow.lastPeriodIndex) {
        val logical = durationUs(periodWindow.durationUs)
        if (logical != C.TIME_UNSET) period.durationUs = logical + periodWindow.positionInFirstPeriodUs
      }
      return period
    }
  }

  private fun durationUs(nativeUs: Long): Long = when {
    durationMs > 0L -> durationMs * 1000L
    nativeUs != C.TIME_UNSET -> nativeUs + offsetMs * 1000L
    else -> C.TIME_UNSET
  }
}
