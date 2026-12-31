package qa.synthy.auto;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.ComponentName;
import android.media.browse.MediaBrowser;
import android.os.Bundle;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** Runs under the test APK's UID, without a media-control permission or listener grant. */
public final class UntrustedBrowserTest extends Instrumentation {
  private MediaBrowser browser;
  @Override public void onCreate(Bundle args) {
    super.onCreate(args);
    start();
  }
  @Override public void onStart() {
    Bundle report = new Bundle();
    int status = Activity.RESULT_CANCELED;
    try {
      CompletableFuture<Boolean> allowed = new CompletableFuture<>();
      runOnMainSync(() -> {
        ComponentName service = new ComponentName("com.aaditagrawal.beatly.autoqa", "expo.modules.audio.service.AudioControlsService");
        browser = new MediaBrowser(getTargetContext(), service, new MediaBrowser.ConnectionCallback() {
          @Override public void onConnected() { allowed.complete(true); }
          @Override public void onConnectionFailed() { allowed.complete(false); }
        }, null);
        browser.connect();
      });
      if (allowed.get(15, TimeUnit.SECONDS)) throw new AssertionError("Untrusted app could browse");
      report.putString("result", "PASS");
      status = Activity.RESULT_OK;
    } catch (Throwable error) {
      report.putString("failure", error.toString());
    } finally {
      if (browser != null) runOnMainSync(() -> browser.disconnect());
      finish(status, report);
    }
  }
}
