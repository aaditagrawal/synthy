import android.app.UiAutomation;
import android.graphics.Point;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.File;

/** Uses the platform dump command's shell bridge, without requiring a quiet event stream. */
@SuppressWarnings("deprecation")
public final class BeatlyHierarchy {
    public static void main(String[] args) throws Exception {
        Class<?> wrapperType = Class.forName("com.android.uiautomator.core.UiAutomationShellWrapper");
        Object wrapper = wrapperType.getConstructor().newInstance();
        wrapperType.getMethod("connect").invoke(wrapper);
        try {
            UiAutomation automation = (UiAutomation) wrapperType.getMethod("getUiAutomation").invoke(wrapper);
            AccessibilityNodeInfo root = null;
            for (int attempt = 0; attempt < 20 && root == null; attempt++) {
                Thread.sleep(150);
                root = automation.getRootInActiveWindow();
            }
            if (root == null) throw new IllegalStateException("No active accessibility window");
            Class<?> managerType = Class.forName("android.hardware.display.DisplayManagerGlobal");
            Object manager = managerType.getMethod("getInstance").invoke(null);
            Display display = (Display) managerType.getMethod("getRealDisplay", int.class).invoke(manager, 0);
            Point size = new Point();
            display.getSize(size);
            File output = new File(args[0]);
            Class.forName("com.android.uiautomator.core.AccessibilityNodeInfoDumper")
                .getMethod("dumpWindowToFile", AccessibilityNodeInfo.class, File.class,
                    int.class, int.class, int.class)
                .invoke(null, root, output, display.getRotation(), size.x, size.y);
            if (!output.isFile() || output.length() == 0) {
                throw new IllegalStateException("No hierarchy file was produced");
            }
        } finally {
            wrapperType.getMethod("disconnect").invoke(wrapper);
        }
    }
}
