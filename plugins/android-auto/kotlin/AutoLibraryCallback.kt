package expo.modules.audio.service

import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Process
import android.content.ContentResolver
import android.net.Uri
import android.provider.MediaStore
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import android.os.Bundle
import androidx.media3.session.CommandButton
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaConstants
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSession.ControllerInfo
import androidx.media3.session.MediaSession.MediaItemsWithStartPosition
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

@UnstableApi
internal class AutoLibraryCallback(
  private val service: AudioControlsService, private val requests: AutoRequests
) : MediaLibrarySession.Callback {
  // Construct and decode bounded binder pages away from the player looper and JS runtime.
  private val metadataExecutor = ThreadPoolExecutor(0, 1, 20, TimeUnit.SECONDS, LinkedBlockingQueue()) {
    Thread(it, "Synthy car metadata")
  }
  private val label = service.applicationInfo.loadLabel(service.packageManager).toString()
  private val parents = LinkedHashSet<String>()
  private fun drawable(id: Int) = Uri.Builder().scheme(ContentResolver.SCHEME_ANDROID_RESOURCE)
    .authority(service.packageName).appendPath(id.toString()).build()

  private val tabIcons = mapOf(
    "home" to expo.modules.audio.R.drawable.synthy_car_home,
    "playlists" to expo.modules.audio.R.drawable.synthy_car_playlists,
    "liked" to expo.modules.audio.R.drawable.synthy_liked_tab,
    "library" to expo.modules.audio.R.drawable.synthy_car_library,
  ).mapValues { (_, resource) -> drawable(resource) }
  private val shelfIcons = tabIcons + mapOf(
    "downloads" to android.R.drawable.stat_sys_download_done,
    "songs" to android.R.drawable.ic_media_play, "albums" to android.R.drawable.ic_menu_gallery,
    "artists" to android.R.drawable.ic_menu_myplaces, "genres" to android.R.drawable.ic_menu_sort_alphabetically,
    "recent" to android.R.drawable.ic_menu_recent_history, "queue" to android.R.drawable.ic_menu_more,
  ).mapValues { (_, resource) ->
    Uri.Builder().scheme(ContentResolver.SCHEME_ANDROID_RESOURCE).authority("android")
      .appendPath("drawable").appendPath(service.resources.getResourceEntryName(resource)).build()
  }
  // White Play and Shuffle marks for collection action rows, addressed by id like the Liked mark.
  private val actionIcons = mapOf(
    "play" to expo.modules.audio.R.drawable.synthy_action_play,
    "shuffle" to expo.modules.audio.R.drawable.synthy_action_shuffle,
  ).mapValues { (_, id) -> drawable(id) }
  private val rootStyles = LibraryParams.Builder().setExtras(Bundle().apply {
    putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
    putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
  }).build()
  private val root = MediaItem.Builder().setMediaId("root").setMediaMetadata(
    MediaMetadata.Builder().setTitle(label).setIsBrowsable(true).setIsPlayable(false)
      .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED).build()
  ).build()

  override fun onConnect(session: MediaSession, controller: ControllerInfo): MediaSession.ConnectionResult {
    val permitted = controller.uid == Process.myUid() || controller.isTrusted ||
      (session.isAutoCompanionController(controller) && verifiedAuto(controller))
    if (!permitted) return MediaSession.ConnectionResult.reject()
    AutoArtworkProvider.grantReader(service, controller.packageName, controller.uid, renew = true)
    if (session.isAutoCompanionController(controller)) {
      // Android Auto lists these as Now Playing actions. They appear once a car connects.
      modeSession = java.lang.ref.WeakReference(session)
      session.setMediaButtonPreferences(modeButtons())
    }
    return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
      .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon()
        .add(SHUFFLE).add(REPEAT).build())
      .setAvailablePlayerCommands(Player.Commands.Builder().addAll(
        Player.COMMAND_GET_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_METADATA, Player.COMMAND_GET_AUDIO_ATTRIBUTES,
        Player.COMMAND_SET_MEDIA_ITEM, Player.COMMAND_PREPARE, Player.COMMAND_PLAY_PAUSE, Player.COMMAND_STOP,
        Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_PREVIOUS,
        Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM
      ).build())
      .build()
  }

  private fun verifiedAuto(controller: ControllerInfo): Boolean {
    val pm = service.packageManager
    val systemFlags = ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP
    return try {
      val auto = pm.getApplicationInfo(controller.packageName, 0)
      if (auto.uid != controller.uid) return false
      if ((auto.flags and systemFlags) != 0) return true
      // Android 9 can install Auto through Play. Require the same signing identity as
      // the system installation of Play services on those devices.
      val gms = pm.getApplicationInfo("com.google.android.gms", 0)
      (gms.flags and systemFlags) != 0 &&
        pm.checkSignatures(controller.packageName, gms.packageName) == PackageManager.SIGNATURE_MATCH
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }
  }

  override fun onDisconnected(session: MediaSession, controller: ControllerInfo) {
    requests.disconnect(controller)
  }

  override fun onGetLibraryRoot(session: MediaLibrarySession, browser: ControllerInfo, params: LibraryParams?) =
    Futures.immediateFuture(LibraryResult.ofItem(root, rootStyles))

  private fun libraryError(code: Int) = SessionError(code, when (code) {
    SessionError.ERROR_SESSION_AUTHENTICATION_EXPIRED -> "Sign in to $label on your phone."
    SessionError.ERROR_BAD_VALUE -> "This item is no longer available."
    else -> "$label could not load this item. Try again."
  })

  private fun kind(id: String) = id.split('/', limit = 4).getOrNull(2)

  private fun page(browser: ControllerInfo, action: String, id: String, page: Int, size: Int, params: LibraryParams?):
    ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
    val offset = page.toLong() * size
    if (offset !in 0L..Int.MAX_VALUE.toLong() || size <= 0) {
      return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE))
    }
    return Futures.transform(requests.request(browser, action, id, offset.toInt(), size), { reply ->
      checkNotNull(reply)
      if (reply.error != 0) {
        LibraryResult.ofError(libraryError(reply.error))
      } else {
        val entries = JSONArray(reply.json)
        val items = ArrayList<MediaItem>(entries.length())
        for (i in 0 until entries.length()) {
          val row = entries.getJSONObject(i)
          val mediaId = row.getString("id")
          val browsable = row.getBoolean("browsable")
          val parts = mediaId.split('/', limit = 4)
          val kind = parts.getOrNull(2)
          val shelf = parts.getOrNull(3) == "///"
          val metadata = MediaMetadata.Builder()
            .setTitle(row.getString("title")).setSubtitle(row.optString("subtitle"))
            .setIsBrowsable(browsable).setIsPlayable(row.getBoolean("playable"))
            .setMediaType(when {
              !browsable -> MediaMetadata.MEDIA_TYPE_MUSIC
              kind == "albums" -> MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
              kind == "artists" -> MediaMetadata.MEDIA_TYPE_FOLDER_ARTISTS
              kind == "genres" -> MediaMetadata.MEDIA_TYPE_FOLDER_GENRES
              kind == "playlists" -> MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS
              kind == "album" -> MediaMetadata.MEDIA_TYPE_ALBUM
              kind == "artist" -> MediaMetadata.MEDIA_TYPE_ARTIST
              kind == "genre" -> MediaMetadata.MEDIA_TYPE_GENRE
              kind == "playlist" -> MediaMetadata.MEDIA_TYPE_PLAYLIST
              else -> MediaMetadata.MEDIA_TYPE_FOLDER_MIXED
            })
          val extras = Bundle()
          row.optString("group").takeIf { it.isNotEmpty() }?.let {
            extras.putString(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, it)
          }
          if (shelf && kind == "albums") {
            extras.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM)
          }
          val progress = row.optDouble("completion")
          if (progress.isFinite()) {
            extras.putInt(MediaConstants.EXTRAS_KEY_COMPLETION_STATUS, if (progress >= 1)
              MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_FULLY_PLAYED else MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_PARTIALLY_PLAYED)
            extras.putDouble(MediaConstants.EXTRAS_KEY_COMPLETION_PERCENTAGE, progress)
          }
          if (!extras.isEmpty) metadata.setExtras(extras)
          val actionIcon = actionIcons[row.optString("icon")]
          if (actionIcon != null) {
            metadata.setArtworkUri(actionIcon)
          } else if (parts.size == 4 && parts[0] == "car") {
            val uri = if (browsable && shelf) shelfIcons[kind] else
              AutoArtworkProvider.image(service, browser.packageName, browser.uid, parts[1],
                row.optString("artworkFile"), row.optString("downloadArt"))
            if (uri != null) metadata.setArtworkUri(uri)
          }
          items.add(MediaItem.Builder().setMediaId(mediaId).setMediaMetadata(metadata.build()).build())
        }
        LibraryResult.ofItemList(items, params)
      }
    }, metadataExecutor)
  }

  override fun onGetChildren(session: MediaLibrarySession, browser: ControllerInfo, parentId: String,
                             page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
    // Framework MediaBrowser does not identify all subscriptions on every supported API level.
    // Remember recent parents so data changes also reach those legacy clients.
    parents.remove(parentId)
    parents.add(parentId)
    if (parents.size > 128) parents.remove(parents.first())
    return page(browser, "browse", parentId, page, pageSize, params)
  }

  fun invalidate(session: MediaLibrarySession, scope: String) {
    val changes = scope.split(',').toSet()
    parents.toList().forEach { parent ->
      val kind = kind(parent)
      if ("all" in changes ||
          ("artwork" in changes && kind != null && kind != "library" && kind != "genres") ||
          ("history" in changes && (kind == "home" || kind == "recent")) ||
          ("queue" in changes && (kind == "home" || kind == "queue"))) {
        session.notifyChildrenChanged(parent, Int.MAX_VALUE, null)
      }
    }
  }

  override fun onGetItem(session: MediaLibrarySession, browser: ControllerInfo, mediaId: String): ListenableFuture<LibraryResult<MediaItem>> {
    if (mediaId == "root") return Futures.immediateFuture(LibraryResult.ofItem(root, null))
    return Futures.transform(page(browser, "item", mediaId, 0, 1, null), { result ->
      val item = result?.value?.firstOrNull()
      if (item != null) LibraryResult.ofItem(item, null)
      else LibraryResult.ofError(result?.sessionError ?: libraryError(SessionError.ERROR_BAD_VALUE))
    }, AutoRequests.mainExecutor)
  }

  override fun onSearch(session: MediaLibrarySession, browser: ControllerInfo, query: String, params: LibraryParams?): ListenableFuture<LibraryResult<Void>> {
    val result = requests.request(browser, "searchCount", query, 0, Int.MAX_VALUE)
    return Futures.transform(result, { response ->
      // Legacy clients wait for this notification before requesting their items, even if empty.
      session.notifySearchResultChanged(browser, query, response?.json?.toIntOrNull() ?: 0, params)
      if (response == null || response.error != 0) LibraryResult.ofError(libraryError(response?.error ?: SessionError.ERROR_UNKNOWN))
      else LibraryResult.ofVoid()
    }, AutoRequests.mainExecutor)
  }

  override fun onGetSearchResult(session: MediaLibrarySession, browser: ControllerInfo, query: String,
                                 page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
    return page(browser, "search", query, page, pageSize, params)
  }

  override fun onSetMediaItems(session: MediaSession, controller: ControllerInfo, mediaItems: List<MediaItem>,
                               startIndex: Int, startPositionMs: Long): ListenableFuture<MediaItemsWithStartPosition> {
    val item = mediaItems.singleOrNull()
      ?: return Futures.immediateFailedFuture(IllegalArgumentException("Select one library item."))
    val voice = voiceFields(item.requestMetadata.extras)
    val query = item.requestMetadata.searchQuery ?: if (voice.isNotEmpty() && item.mediaId.isBlank()) "" else null
    val action = if (query != null) "selectSearch" else "select"
    if (query == null && item.mediaId.isBlank()) {
      return Futures.immediateFailedFuture(IllegalArgumentException("Missing library item."))
    }
    return Futures.transform(requests.request(controller, action, query ?: item.mediaId, voice = voice), { response ->
      if (response == null || response.error != 0) {
        session.sendError(controller, libraryError(response?.error ?: SessionError.ERROR_UNKNOWN))
        throw IllegalStateException("Selection unavailable")
      }
      // The shared queue has loaded the item. CHANGE_MEDIA_ITEMS is unavailable; with an
      // empty result Media3 skips setMediaItem and performs just the requested Prepare/Play.
      MediaItemsWithStartPosition(emptyList(), C.INDEX_UNSET, C.TIME_UNSET)
    }, AutoRequests.mainExecutor)
  }

  private fun voiceFields(extras: Bundle?): Map<String, String> = buildMap {
    if (extras == null) return@buildMap
    val fields = mapOf(
      "title" to MediaStore.EXTRA_MEDIA_TITLE, "album" to MediaStore.EXTRA_MEDIA_ALBUM,
      "artist" to MediaStore.EXTRA_MEDIA_ARTIST, "playlist" to MediaStore.EXTRA_MEDIA_PLAYLIST,
      "genre" to MediaStore.EXTRA_MEDIA_GENRE,
    )
    fields.forEach { (name, key) ->
      extras.getString(key)?.trim()?.take(256)?.takeUnless(String::isBlank)?.let { put(name, it) }
    }
    when (extras.getString(MediaStore.EXTRA_MEDIA_FOCUS)) {
      MediaStore.Audio.Media.ENTRY_CONTENT_TYPE -> put("focus", "song")
      MediaStore.Audio.Albums.ENTRY_CONTENT_TYPE -> put("focus", "album")
      MediaStore.Audio.Artists.ENTRY_CONTENT_TYPE -> put("focus", "artist")
      MediaStore.Audio.Playlists.ENTRY_CONTENT_TYPE -> put("focus", "playlist")
      MediaStore.Audio.Genres.ENTRY_CONTENT_TYPE -> put("focus", "genre")
    }
  }

  override fun onPlaybackResumption(session: MediaSession, controller: ControllerInfo,
                                    isForPlayback: Boolean): ListenableFuture<MediaItemsWithStartPosition> {
    val empty = MediaItemsWithStartPosition(emptyList(), C.INDEX_UNSET, C.TIME_UNSET)
    // The forwarding player's Play loads the shared queue at its saved position. A boot-time
    // metadata request only needs one local row and must never start playback.
    if (isForPlayback) return Futures.immediateFuture(empty)
    return Futures.transform(page(controller, "resumeItem", "", 0, 1, null), { result ->
      val item = result?.value?.firstOrNull()
      if (item == null) empty else MediaItemsWithStartPosition(listOf(item), 0, C.TIME_UNSET)
    }, AutoRequests.mainExecutor)
  }
  override fun onCustomCommand(session: MediaSession, controller: ControllerInfo, customCommand: SessionCommand,
                               args: Bundle): ListenableFuture<SessionResult> {
    val action = when (customCommand.customAction) {
      SHUFFLE.customAction -> "shuffle"
      REPEAT.customAction -> "repeat"
      else -> return Futures.immediateFuture(SessionResult(SessionError.ERROR_NOT_SUPPORTED))
    }
    // The phone's queue owns both modes. Its new state arrives through playbackModes().
    return Futures.transform(requests.request(controller, action), { reply ->
      if (reply == null || reply.error != 0) SessionResult(reply?.error ?: SessionError.ERROR_UNKNOWN)
      else SessionResult(SessionResult.RESULT_SUCCESS)
    }, AutoRequests.mainExecutor)
  }

  companion object {
    private val SHUFFLE = SessionCommand("expo.modules.audio.auto.SHUFFLE", Bundle.EMPTY)
    private val REPEAT = SessionCommand("expo.modules.audio.auto.REPEAT", Bundle.EMPTY)
    @Volatile private var shuffle = false
    @Volatile private var repeat = "off"
    private var modeSession: java.lang.ref.WeakReference<MediaSession>? = null

    private fun modeButtons(): List<CommandButton> = listOf(
      CommandButton.Builder(if (shuffle) CommandButton.ICON_SHUFFLE_ON else CommandButton.ICON_SHUFFLE_OFF)
        .setDisplayName(if (shuffle) "Shuffle on" else "Shuffle off")
        .setSessionCommand(SHUFFLE).setSlots(CommandButton.SLOT_OVERFLOW).build(),
      CommandButton.Builder(when (repeat) {
        "all" -> CommandButton.ICON_REPEAT_ALL
        "one" -> CommandButton.ICON_REPEAT_ONE
        else -> CommandButton.ICON_REPEAT_OFF
      }).setDisplayName(when (repeat) { "all" -> "Repeat all"; "one" -> "Repeat one"; else -> "Repeat off" })
        .setSessionCommand(REPEAT).setSlots(CommandButton.SLOT_OVERFLOW).build(),
    )

    /** The phone's queue changed shuffle or repeat. Refresh the car's Now Playing actions. */
    fun playbackModes(shuffleOn: Boolean, repeatMode: String) {
      AutoRequests.mainExecutor.execute {
        if (shuffle == shuffleOn && repeat == repeatMode) return@execute
        shuffle = shuffleOn
        repeat = repeatMode
        modeSession?.get()?.takeIf { it.connectedControllers.any(it::isAutoCompanionController) }
          ?.setMediaButtonPreferences(modeButtons())
      }
    }
  }
}
