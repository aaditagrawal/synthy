// Request an advertised 120 Hz mode for Synthy's window. Android retains the final vote.
const { withMainActivity } = require('expo/config-plugins');

module.exports = function withHighRefresh(config) {
  return withMainActivity(config, mod => {
    const activity = mod.modResults;
    const marker = '// Synthy high-refresh window';
    if (activity.contents.includes(marker)) return mod;
    const anchor = 'class MainActivity : ReactActivity() {';
    if (activity.language !== 'kt' || !activity.contents.includes(anchor)) {
      throw new Error('The MainActivity template changed. Check high-refresh integration.');
    }
    activity.contents = activity.contents.replace(anchor, anchor + `
  ${marker}
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val screen = window.decorView.display ?: return
    val current = screen.mode
    if (current.refreshRate > 121f) return
    val target = screen.supportedModes.firstOrNull {
      it.physicalWidth == current.physicalWidth && it.physicalHeight == current.physicalHeight &&
        kotlin.math.abs(it.refreshRate - 120f) < 1f
    } ?: return
    val attributes = window.attributes
    if (attributes.preferredDisplayModeId == 0 && attributes.preferredRefreshRate == 0f) {
      attributes.preferredRefreshRate = target.refreshRate
      window.attributes = attributes
    }
  }
`);
    return mod;
  });
};
