package expo.modules.audio.service

import android.os.Looper
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi

/** No decoder, data source or audio focus is needed to connect and browse a stopped app. */
@UnstableApi
internal class IdleAutoPlayer : SimpleBasePlayer(Looper.getMainLooper()) {
  private val idleState = State.Builder()
    .setAvailableCommands(Player.Commands.Builder().addAll(
      Player.COMMAND_GET_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_METADATA,
      Player.COMMAND_PLAY_PAUSE, Player.COMMAND_STOP, Player.COMMAND_SET_MEDIA_ITEM
    ).build())
    .build()
  override fun getState(): State = idleState
}

/** The phone owns queue occurrences, repeat/shuffle, transcode offsets, and playback intent. */
@UnstableApi
internal class AutoSessionPlayer(
  player: Player,
  private val tracks: Boolean,
  private val timeline: AutoTimeline?,
  private val command: (String, String) -> Unit
) : ForwardingPlayer(player) {
  private val window = Timeline.Window()
  private var nativeTimeline: Timeline? = null
  private var logicalTimeline: Timeline? = null

  private fun currentFacts(): AutoTimeline? {
    val facts = timeline ?: return null
    val windows = super.getCurrentTimeline()
    return facts.takeIf { !windows.isEmpty && windows.getWindow(currentMediaItemIndex, window).uid == it.windowUid }
  }

  override fun getCurrentTimeline(): Timeline {
    val original = super.getCurrentTimeline()
    val facts = timeline ?: return original
    if (original !== nativeTimeline) {
      nativeTimeline = original
      logicalTimeline = facts.adapt(original)
    }
    return checkNotNull(logicalTimeline)
  }

  override fun getCurrentPosition() = super.getCurrentPosition().let { currentFacts()?.position(it) ?: it }
  override fun getContentPosition() = super.getContentPosition().let { currentFacts()?.position(it) ?: it }
  override fun getBufferedPosition() = super.getBufferedPosition().let { currentFacts()?.position(it) ?: it }
  override fun getContentBufferedPosition() = super.getContentBufferedPosition().let { currentFacts()?.position(it) ?: it }
  override fun getDuration() = super.getDuration().let { currentFacts()?.duration(it) ?: it }
  override fun getContentDuration() = super.getContentDuration().let { currentFacts()?.duration(it) ?: it }
  override fun isCurrentMediaItemSeekable() = currentFacts()?.canSeek == true
  fun logicalPosition(info: Player.PositionInfo) = timeline?.position(info) ?: info

  override fun play() = command("play", "")
  override fun pause() = command("pause", "")
  override fun setPlayWhenReady(playWhenReady: Boolean) = if (playWhenReady) play() else pause()
  override fun stop() = command("stop", "")
  override fun seekTo(positionMs: Long) = command("seek", positionMs.toString())
  override fun seekToNext() = command("next", "")
  override fun seekToNextMediaItem() = seekToNext()
  override fun seekToPrevious() = command("previous", "")
  override fun seekToPreviousMediaItem() = seekToPrevious()
  override fun isCommandAvailable(command: Int) = availableCommands.contains(command)
  override fun getAvailableCommands(): Player.Commands = super.getAvailableCommands().buildUpon()
    .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
    .remove(Player.COMMAND_SEEK_TO_MEDIA_ITEM)
    .add(Player.COMMAND_SET_MEDIA_ITEM)
    .apply {
      if (tracks) addAll(Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
      if (isCurrentMediaItemSeekable) add(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
      else remove(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
    }
    .build()
}
