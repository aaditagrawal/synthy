const { test, expect } = require('bun:test');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('./with-release-signing.cjs'), 'utf8');
function apply(contents) {
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    require: () => ({
      withAppBuildGradle: (_config, transform) => transform({ modResults: { contents } }),
    }),
  });
  return module.exports({}).modResults.contents;
}

const template = `android {
    signingConfigs {
        debug {
            keyAlias 'androiddebugkey'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
        }
    }
}
`;

test('release always uses the dedicated signing config and validates the original key', () => {
  const result = apply(template);
  expect(result).toContain('signingConfig signingConfigs.release');
  expect(result).toContain("dsl.signingConfigs.getByName('release').enableV2Signing = true");
  expect(result).toContain("dsl.signingConfigs.getByName('release').enableV3Signing = true");
  expect(result).toContain("['storeFile', 'storePassword', 'keyAlias', 'keyPassword']");
  expect(result).toContain("!file(beatlySigning['storeFile']).isFile()");
  expect(result).not.toContain('? signingConfigs.release : signingConfigs.debug');
  expect(result).toContain("it.name.toLowerCase(java.util.Locale.ROOT).contains('release')");
  expect(result).toContain('debug {\n            signingConfig signingConfigs.debug');
});

test('reapplying the plugin leaves the generated configuration unchanged', () => {
  const result = apply(template);
  expect(apply(result)).toBe(result);
});

test('older generated projects lose their debug signing fallback', () => {
  const older = apply(template)
    .replace('signingConfig signingConfigs.release', "signingConfig beatlySigning['storeFile'] ? signingConfigs.release : signingConfigs.debug")
    .replace(/gradle.taskGraph.whenReady[\s\S]*?(?=\nandroid \{)/, '');
  const result = apply(older);
  expect(result).toContain('gradle.taskGraph.whenReady');
  expect(result).not.toContain('? signingConfigs.release : signingConfigs.debug');
  expect(result.match(/def beatlySigningFile/g)).toHaveLength(1);
});

test('unknown Gradle templates fail visibly', () => {
  expect(() => apply('plugins {}')).toThrow('template changed');
  expect(() => apply('android {\n signingConfigs {}\n buildTypes {}\n}')).toThrow('could not be applied');
});
