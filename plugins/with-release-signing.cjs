// Signs Android release builds with the dedicated Rill key kept outside the repository.
// The key lives at ~/.local/share/beatly/signing (override with BEATLY_SIGNING_PROPERTIES).
// Never regenerate it: Unobtainium and installed copies are pinned to its certificate.
const { withAppBuildGradle } = require('expo/config-plugins');

const MARKER = '// beatly-release-signing';

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    let gradle = cfg.modResults.contents;
    const loader = `
${MARKER}
def beatlySigningFile = new File(System.getenv('BEATLY_SIGNING_PROPERTIES') ?: (System.getProperty('user.home') + '/.local/share/beatly/signing/keystore.properties'))
def beatlySigning = new Properties()
if (beatlySigningFile.exists()) { beatlySigningFile.withInputStream { beatlySigning.load(it) } }
gradle.taskGraph.whenReady { graph ->
    if (graph.allTasks.any { it.project == project && it.name.toLowerCase(java.util.Locale.ROOT).contains('release') }) {
        def required = ['storeFile', 'storePassword', 'keyAlias', 'keyPassword']
        if (required.any { !beatlySigning[it] } || !file(beatlySigning['storeFile']).isFile()) {
            throw new GradleException('Restore the original Rill release signing properties and key. Debug signing is forbidden for release.')
        }
    }
}
androidComponents.finalizeDsl { dsl ->
    dsl.signingConfigs.getByName('release').enableV2Signing = true
    dsl.signingConfigs.getByName('release').enableV3Signing = true
}
`.trim();
    if (gradle.includes(MARKER)) {
      gradle = gradle.replace(/\/\/ beatly-release-signing[\s\S]*?(?=^android \{)/m, `${loader}\n`);
    } else {
      if (!/^android \{/m.test(gradle)) throw new Error('Rill signing: Android Gradle template changed.');
      gradle = gradle.replace(/^android \{/m, `${loader}\nandroid {`);
    }

    if (!/signingConfigs \{\s*release \{/m.test(gradle)) gradle = gradle.replace(
      /signingConfigs \{\s*debug \{/m,
      `signingConfigs {
        release {
            if (beatlySigning['storeFile']) {
                storeFile file(beatlySigning['storeFile'])
                storePassword beatlySigning['storePassword']
                keyAlias beatlySigning['keyAlias']
                keyPassword beatlySigning['keyPassword']
            }
        }
        debug {`
    );

    // Point the release build type at the release config (template points it at debug).
    gradle = gradle.replace(
      /signingConfig beatlySigning\['storeFile'\] \? signingConfigs\.release : signingConfigs\.debug/g,
      'signingConfig signingConfigs.release'
    );
    gradle = gradle.replace(/(release \{[^{}]*?)signingConfig signingConfigs\.debug/m, '$1signingConfig signingConfigs.release');
    if (!/signingConfigs \{\s*release \{/m.test(gradle) || !/release \{[^{}]*?signingConfig signingConfigs\.release/m.test(gradle)) {
      throw new Error('Rill signing: release configuration could not be applied to the Android Gradle template.');
    }

    cfg.modResults.contents = gradle;
    return cfg;
  });
};
