const fs = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

// Android Auto and handset transport controls bind to the same MediaLibrarySession.
const serviceName = 'expo.modules.audio.service.AudioControlsService';
const libraryActions = [
  'androidx.media3.session.MediaLibraryService',
  'android.media.browse.MediaBrowserService',
];

module.exports = function withAndroidAuto(config) {
  config = withAndroidManifest(config, mod => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const service = app.service?.find(entry => entry.$['android:name'] === serviceName);
    if (!service) throw new Error('Android Auto requires the expo-audio background playback service.');
    service.$['android:exported'] = 'true';
    const filters = service['intent-filter'] ??= [];
    const actions = new Set(filters.flatMap(filter => (filter.action ?? []).map(action => action.$['android:name'])));
    const missing = libraryActions.filter(name => !actions.has(name));
    if (missing.length) filters.push({ action: missing.map(name => ({ $: { 'android:name': name } })) });
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app, 'com.google.android.gms.car.application', '@xml/automotive_app_desc', 'resource',
    );
    const providers = app.provider ??= [];
    const artworkProvider = 'expo.modules.audio.service.AutoArtworkProvider';
    if (!providers.some(entry => entry.$['android:name'] === artworkProvider)) {
      providers.push({ $: {
        'android:name': artworkProvider,
        'android:authorities': '${applicationId}.autoart',
        'android:exported': 'false',
        'android:grantUriPermissions': 'true',
      } });
    }
    return mod;
  });

  return withDangerousMod(config, ['android', async mod => {
    const xml = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    await fs.mkdir(xml, { recursive: true });
    await fs.writeFile(path.join(xml, 'automotive_app_desc.xml'),
      '<?xml version="1.0" encoding="utf-8"?>\n<automotiveApp>\n    <uses name="media" />\n</automotiveApp>\n');
    return mod;
  }]);
};
