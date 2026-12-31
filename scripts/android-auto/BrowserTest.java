package qa.synthy.auto;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.ComponentName;
import android.content.pm.ProviderInfo;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.browse.MediaBrowser;
import android.media.browse.MediaBrowser.MediaItem;
import android.media.session.MediaController;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.view.KeyEvent;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** Exercises the Android framework protocol used by Android Auto, without launching a phone activity. */
public final class BrowserTest extends Instrumentation {
  private MediaBrowser browser;
  private boolean signedOut;
  private boolean offline;
  private boolean artwork;
  private boolean carArtwork;
  private boolean controllerCheck;
  private boolean collections;
  private boolean voice;
  private boolean resume;
  private final Bundle report = new Bundle();

  @Override public void onCreate(Bundle args) {
    super.onCreate(args);
    signedOut = "signedOut".equals(args.getString("mode"));
    offline = "offline".equals(args.getString("mode"));
    artwork = "artwork".equals(args.getString("mode"));
    carArtwork = "carArtwork".equals(args.getString("mode"));
    controllerCheck = "controls".equals(args.getString("mode"));
    collections = "collections".equals(args.getString("mode"));
    voice = "voice".equals(args.getString("mode"));
    resume = "resume".equals(args.getString("mode"));
    start();
  }

  @Override public void onStart() {
    int status = Activity.RESULT_CANCELED;
    try {
      long started = SystemClock.elapsedRealtime();
      CompletableFuture<Boolean> ready = new CompletableFuture<>();
      runOnMainSync(() -> {
        ComponentName service = new ComponentName(getTargetContext(), "expo.modules.audio.service.AudioControlsService");
        browser = new MediaBrowser(getTargetContext(), service, new MediaBrowser.ConnectionCallback() {
          @Override public void onConnected() { ready.complete(true); }
          @Override public void onConnectionFailed() { ready.complete(false); }
        }, null);
        browser.connect();
      });
      if (!ready.get(12, TimeUnit.SECONDS)) throw new AssertionError("Media browser connection rejected");
      List<MediaItem> root = children(browser.getRoot());
      report.putLong("coldRootMs", SystemClock.elapsedRealtime() - started);
      checkArtProvider();
      if (signedOut) find(root, "Sign in on your phone");
      else if (controllerCheck) checkControls(root);
      else if (carArtwork) checkCarArtwork(root);
      else if (collections) checkCollections(root);
      else if (voice || resume) checkVoiceAndResume(root);
      else {
        MediaItem libraryRoot = find(root, "Library");
        Uri icon = libraryRoot.getDescription().getIconUri();
        if (icon == null || !"android.resource".equals(icon.getScheme())) throw new AssertionError("Missing root tab icon");
        String library = libraryRoot.getMediaId();
        List<MediaItem> shelves = children(library);
        String songs = find(shelves, "Songs").getMediaId();
        List<MediaItem> tracks = songs(children(songs));
        if (tracks.size() < 2) throw new AssertionError("Sync at least two fixture songs on the phone first");
        if (offline && songs(children(find(shelves, "Downloads").getMediaId())).size() != tracks.size()) {
          throw new AssertionError("Offline library contains tracks outside Downloads");
        }
        long[] samples = new long[9];
        for (int i = 0; i < samples.length; i++) {
          long start = SystemClock.elapsedRealtimeNanos();
          children(songs);
          samples[i] = SystemClock.elapsedRealtimeNanos() - start;
        }
        Arrays.sort(samples);
        report.putDouble("warmSongsMedianMs", samples[4] / 1_000_000.0);
        MediaItem first = tracks.get(0);
        if (artwork) checkCover(first.getDescription().getIconUri());
        String title = first.getDescription().getTitle().toString();
        MediaController controller = new MediaController(getTargetContext(), browser.getSessionToken());
        MediaController.TransportControls controls = controller.getTransportControls();
        controls.prepareFromMediaId(first.getMediaId(), null);
        until("prepare metadata", () -> title.equals(title(controller)));
        if (artwork) {
          until("now playing artwork", () -> controller.getMetadata().getString(MediaMetadata.METADATA_KEY_ART_URI) != null);
          checkCover(Uri.parse(controller.getMetadata().getString(MediaMetadata.METADATA_KEY_ART_URI)));
        }
        if (state(controller) == PlaybackState.STATE_PLAYING) throw new AssertionError("Prepare started audio");
        controls.play();
        until("play", () -> state(controller) == PlaybackState.STATE_PLAYING);
        controls.pause();
        until("pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
        controls.seekTo(1000);
        until("seek", () -> controller.getPlaybackState().getPosition() >= 900);
        controls.skipToNext();
        until("next track", () -> tracks.get(1).getDescription().getTitle().toString().equals(title(controller)));
        controls.skipToPrevious();
        until("previous track", () -> title.equals(title(controller)));
        controls.playFromMediaId(tracks.get(1).getMediaId(), null);
        until("play by ID", () -> tracks.get(1).getDescription().getTitle().toString().equals(title(controller))
            && state(controller) == PlaybackState.STATE_PLAYING);
        controls.playFromSearch(title, null);
        until("voice playback", () -> title.equals(title(controller)) && state(controller) == PlaybackState.STATE_PLAYING);
        controls.pause();
        until("final pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
      }
      report.putString("result", "PASS");
      status = Activity.RESULT_OK;
    } catch (Throwable error) {
      report.putString("failure", error.toString());
    } finally {
      if (browser != null) runOnMainSync(() -> browser.disconnect());
      finish(status, report);
    }
  }

  private void checkVoiceAndResume(List<MediaItem> root) throws Exception {
    Bundle hints = browser.getExtras();
    if (hints == null || !hints.getBoolean("android.media.browse.SEARCH_SUPPORTED")
        || hints.getInt("android.media.browse.CONTENT_STYLE_PLAYABLE_HINT") != 1) {
      throw new AssertionError("Missing head-unit search and list hints");
    }
    String library = find(root, "Library").getMediaId();
    List<MediaItem> shelves = children(library);
    find(shelves, "Genres");
    List<MediaItem> tracks = songs(children(find(shelves, "Songs").getMediaId()));
    if (tracks.size() < 2) throw new AssertionError("Need two distinct fixture songs");
    MediaItem target = tracks.get(1);
    String wanted = target.getDescription().getTitle().toString();
    MediaController controller = new MediaController(getTargetContext(), browser.getSessionToken());
    MediaController.TransportControls controls = controller.getTransportControls();
    if (voice) {
      Bundle request = new Bundle();
      request.putString(MediaStore.EXTRA_MEDIA_FOCUS, MediaStore.Audio.Media.ENTRY_CONTENT_TYPE);
      request.putString(MediaStore.EXTRA_MEDIA_TITLE, wanted);
      request.putString(MediaStore.EXTRA_MEDIA_ARTIST, target.getDescription().getSubtitle().toString());
      long started = SystemClock.elapsedRealtime();
      controls.playFromSearch(tracks.get(0).getDescription().getTitle().toString(), request);
      until("voice extras take precedence", () -> wanted.equals(title(controller)) && state(controller) == PlaybackState.STATE_PLAYING);
      report.putLong("voiceToPlayingMs", SystemClock.elapsedRealtime() - started);
      controls.pause();
      until("voice pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
      controls.seekTo(2_500);
      until("saved position", () -> controller.getPlaybackState().getPosition() >= 2_400);
      // Pause also flushes the locally saved position before the next instrumentation cold start.
      controls.pause();
      SystemClock.sleep(300);
    } else {
      String resumeId = library.split("/", -1)[1];
      MediaItem preview = item("car/" + resumeId + "/resume////");
      if (!wanted.contentEquals(preview.getDescription().getTitle())) throw new AssertionError("Wrong saved metadata");
      if (state(controller) == PlaybackState.STATE_PLAYING) throw new AssertionError("Browsing or preview started audio");
      long started = SystemClock.elapsedRealtime();
      controls.play();
      until("cold resume at saved position", () -> wanted.equals(title(controller))
          && state(controller) == PlaybackState.STATE_PLAYING && controller.getPlaybackState().getPosition() >= 2_400);
      report.putLong("resumeToPlayingMs", SystemClock.elapsedRealtime() - started);
      controls.pause();
      until("resume pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
    }
  }

  private void checkControls(List<MediaItem> root) throws Exception {
    String rootId = browser.getRoot();
    checkMenu(root, children(rootId), true);
    String library = find(root, "Library").getMediaId();
    List<MediaItem> shelves = children(library);
    String songs = find(shelves, "Songs").getMediaId();
    List<MediaItem> tracks = songs(children(songs));
    if (tracks.size() < 2) throw new AssertionError("Sync at least two distinct fixture songs first");

    // A host can return to a previous menu and select the row it had already focused.
    checkMenu(shelves, children(library), true);
    checkMenu(tracks, songs(children(songs)), false);
    MediaItem first = tracks.get(0);
    MediaItem second = tracks.get(1);
    String firstTitle = first.getDescription().getTitle().toString();
    String secondTitle = second.getDescription().getTitle().toString();
    if (firstTitle.equals(secondTitle)) throw new AssertionError("First two fixture songs must have distinct titles");

    MediaController controller = new MediaController(getTargetContext(), browser.getSessionToken());
    MediaController.TransportControls transport = controller.getTransportControls();
    transport.playFromMediaId(first.getMediaId(), null);
    until("select first row", () -> firstTitle.equals(title(controller)) && state(controller) == PlaybackState.STATE_PLAYING);
    pressMediaButton(controller, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE);
    until("toggle pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
    pressMediaButton(controller, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE);
    until("toggle resume", () -> state(controller) == PlaybackState.STATE_PLAYING);
    pressMediaButton(controller, KeyEvent.KEYCODE_MEDIA_PAUSE);
    until("dedicated pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
    // Step between tracks while paused so Previous does not restart a track past the restart threshold.
    pressMediaButton(controller, KeyEvent.KEYCODE_MEDIA_NEXT);
    until("next button", () -> secondTitle.equals(title(controller)));
    pressMediaButton(controller, KeyEvent.KEYCODE_MEDIA_PREVIOUS);
    until("previous button", () -> firstTitle.equals(title(controller)));
    pressMediaButton(controller, KeyEvent.KEYCODE_MEDIA_PLAY);
    until("dedicated play", () -> state(controller) == PlaybackState.STATE_PLAYING);
    transport.pause();
    until("final pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
  }

  /** Tabs, Liked songs as a playlist, Play and Shuffle rows, Home shortcuts and Up next. */
  private void checkCollections(List<MediaItem> root) throws Exception {
    List<String> tabs = new ArrayList<>();
    for (MediaItem item : root) tabs.add(item.getDescription().getTitle().toString());
    if (!tabs.equals(Arrays.asList("Home", "Playlists", "Liked songs", "Library"))) throw new AssertionError("Root tabs " + tabs);
    List<MediaItem> lists = children(find(root, "Playlists").getMediaId());
    if (!find(root, "Liked songs").getMediaId().equals(lists.get(0).getMediaId())) {
      throw new AssertionError("Liked songs is not the first playlist");
    }
    List<MediaItem> songsMenu = children(find(children(find(root, "Library").getMediaId()), "Songs").getMediaId());
    MediaItem play = songsMenu.get(0);
    MediaItem shuffle = songsMenu.get(1);
    if (!"Play".contentEquals(play.getDescription().getTitle()) || !"Shuffle".contentEquals(shuffle.getDescription().getTitle())
        || !play.isPlayable() || !shuffle.isPlayable() || play.isBrowsable()) {
      throw new AssertionError("Collections must start with Play and Shuffle rows");
    }
    for (MediaItem action : Arrays.asList(play, shuffle)) {
      Uri icon = action.getDescription().getIconUri();
      if (icon == null || !"android.resource".equals(icon.getScheme())) throw new AssertionError("Missing action icon");
      try (InputStream input = getTargetContext().getContentResolver().openInputStream(icon)) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeStream(input, null, options);
        if (options.outWidth <= 0) throw new AssertionError("Action icon did not decode: " + icon);
      }
    }
    List<MediaItem> tracks = songs(songsMenu);
    List<String> titles = new ArrayList<>();
    for (MediaItem track : tracks) titles.add(track.getDescription().getTitle().toString());

    MediaController controller = new MediaController(getTargetContext(), browser.getSessionToken());
    MediaController.TransportControls transport = controller.getTransportControls();
    transport.playFromMediaId(shuffle.getMediaId(), null);
    until("shuffle collection", () -> state(controller) == PlaybackState.STATE_PLAYING && titles.contains(title(controller)));

    List<MediaItem> home = children(find(root, "Home").getMediaId());
    find(home, "Shuffle all songs");
    List<MediaItem> upNext = children(find(home, "Up next").getMediaId());
    if (upNext.size() < 2 || !upNext.get(0).getDescription().getSubtitle().toString().startsWith("Now playing")
        || !upNext.get(0).getDescription().getTitle().toString().equals(title(controller))) {
      throw new AssertionError("Up next does not start with the current song");
    }
    String later = upNext.get(1).getDescription().getTitle().toString();
    transport.playFromMediaId(upNext.get(1).getMediaId(), null);
    until("skip within Up next", () -> later.equals(title(controller)) && state(controller) == PlaybackState.STATE_PLAYING);
    transport.playFromMediaId(play.getMediaId(), null);
    until("play collection in order", () -> titles.get(0).equals(title(controller)) && state(controller) == PlaybackState.STATE_PLAYING);
    transport.pause();
    until("final pause", () -> state(controller) == PlaybackState.STATE_PAUSED);
  }

  /** Song rows, without the Play and Shuffle rows that open each collection. */
  private static List<MediaItem> songs(List<MediaItem> items) {
    List<MediaItem> songs = new ArrayList<>();
    for (MediaItem item : items) {
      String[] parts = item.getMediaId().split("/", -1);
      if (parts.length == 7 && parts[4].isEmpty() && (parts[5].equals("play") || parts[5].equals("shuffle"))) continue;
      songs.add(item);
    }
    return songs;
  }

  private static void checkMenu(List<MediaItem> before, List<MediaItem> after, boolean foldersOnly) {
    if (before.size() != after.size()) throw new AssertionError("Menu size changed after browsing back");
    for (int i = 0; i < before.size(); i++) {
      MediaItem item = before.get(i);
      MediaItem refreshed = after.get(i);
      if (!item.getMediaId().equals(refreshed.getMediaId()) || item.getFlags() != refreshed.getFlags()) {
        throw new AssertionError("Menu item changed after browsing back at index " + i);
      }
      if (item.isBrowsable() == item.isPlayable() || (foldersOnly && !item.isBrowsable())) {
        throw new AssertionError("Expected one action per menu item at index " + i);
      }
    }
  }

  private static void pressMediaButton(MediaController controller, int keyCode) {
    long down = SystemClock.uptimeMillis();
    boolean sent = controller.dispatchMediaButtonEvent(new KeyEvent(down, down, KeyEvent.ACTION_DOWN, keyCode, 0));
    controller.dispatchMediaButtonEvent(new KeyEvent(down, SystemClock.uptimeMillis(), KeyEvent.ACTION_UP, keyCode, 0));
    if (!sent) throw new AssertionError("Media session rejected " + KeyEvent.keyCodeToString(keyCode));
  }

  private void checkCover(Uri uri) throws Exception {
    if (uri == null || !"content".equals(uri.getScheme()) ||
        !(getTargetContext().getPackageName() + ".autoart").equals(uri.getAuthority())) {
      throw new AssertionError("Expected scoped artwork URI");
    }
    try (InputStream input = getTargetContext().getContentResolver().openInputStream(uri)) {
      BitmapFactory.Options options = new BitmapFactory.Options();
      options.inJustDecodeBounds = true;
      BitmapFactory.decodeStream(input, null, options);
      if (options.outWidth <= 0 || options.outHeight <= 0) throw new AssertionError("Artwork did not decode");
    }
  }

  // Run on a fresh sign-in, before any phone screen shows these albums. The car fetches the
  // missing covers itself and reloads the list, so the first album gains a readable cover.
  private void checkCarArtwork(List<MediaItem> root) throws Exception {
    String albums = find(children(find(root, "Library").getMediaId()), "Albums").getMediaId();
    List<MediaItem> first = children(albums);
    if (first.isEmpty()) throw new AssertionError("Sync at least one album first");
    report.putBoolean("artOnFirstRead", first.get(0).getDescription().getIconUri() != null);
    long started = SystemClock.elapsedRealtime();
    Uri icon = first.get(0).getDescription().getIconUri();
    while (icon == null && SystemClock.elapsedRealtime() < started + 25_000) {
      SystemClock.sleep(250);
      icon = children(albums).get(0).getDescription().getIconUri();
    }
    if (icon == null) throw new AssertionError("Album cover never reached the car");
    report.putLong("albumArtMs", SystemClock.elapsedRealtime() - started);
    checkCover(icon);
  }

  private void checkArtProvider() throws Exception {
    String authority = getTargetContext().getPackageName() + ".autoart";
    ProviderInfo info = getTargetContext().getPackageManager().resolveContentProvider(authority, 0);
    if (info == null || info.exported || !info.grantUriPermissions) throw new AssertionError("Artwork provider permissions");
    Uri invalid = Uri.parse("content://" + authority + "/stale/cache/unknown.img");
    try (android.os.ParcelFileDescriptor ignored = getTargetContext().getContentResolver().openFileDescriptor(invalid, "r")) {
      throw new AssertionError("Artwork provider accepted an invalid URI");
    } catch (FileNotFoundException expected) { }
  }

  private List<MediaItem> children(String parent) throws Exception {
    CompletableFuture<List<MediaItem>> result = new CompletableFuture<>();
    runOnMainSync(() -> browser.subscribe(parent, new MediaBrowser.SubscriptionCallback() {
      @Override public void onChildrenLoaded(String id, List<MediaItem> items) { result.complete(items); }
      @Override public void onError(String id) { result.completeExceptionally(new AssertionError("Browse failed")); }
    }));
    try { return result.get(25, TimeUnit.SECONDS); }
    finally { runOnMainSync(() -> browser.unsubscribe(parent)); }
  }

  private MediaItem item(String id) throws Exception {
    CompletableFuture<MediaItem> result = new CompletableFuture<>();
    runOnMainSync(() -> browser.getItem(id, new MediaBrowser.ItemCallback() {
      @Override public void onItemLoaded(MediaItem item) { result.complete(item); }
      @Override public void onError(String id) { result.completeExceptionally(new AssertionError("Item unavailable")); }
    }));
    MediaItem item = result.get(12, TimeUnit.SECONDS);
    if (item == null) throw new AssertionError("Item unavailable");
    return item;
  }

  private static MediaItem find(List<MediaItem> items, String title) {
    for (MediaItem item : items) {
      if (title.contentEquals(item.getDescription().getTitle())) return item;
    }
    throw new AssertionError("Missing menu entry " + title + " in " + items.size() + " items");
  }

  private static int state(MediaController c) {
    PlaybackState state = c.getPlaybackState();
    return state == null ? PlaybackState.STATE_NONE : state.getState();
  }

  private static String title(MediaController c) {
    MediaMetadata metadata = c.getMetadata();
    return metadata == null ? null : metadata.getString(MediaMetadata.METADATA_KEY_TITLE);
  }

  private static void until(String step, BooleanSupplier ready) {
    long deadline = SystemClock.elapsedRealtime() + 25_000;
    do {
      if (ready.getAsBoolean()) return;
      SystemClock.sleep(50);
    } while (SystemClock.elapsedRealtime() < deadline);
    throw new AssertionError("Timed out waiting for " + step);
  }
}
