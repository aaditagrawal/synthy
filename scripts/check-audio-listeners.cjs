// Verify the compiled Kotlin wrapper, not just its source. Kotlin delegation silently omitted
// Java default callbacks, leaving Android's lock-screen session with an obsolete playlist.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { homedir, tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const audio = join(root, 'node_modules/expo-audio/android');
const gradle = process.env.GRADLE_USER_HOME || join(homedir(), '.gradle');
const version = readFileSync(join(audio, 'build.gradle'), 'utf8').match(/androidxMedia3Version = "([^"]+)"/)?.[1];
assert(version, 'Cannot determine the installed Media3 version');
const cached = join(gradle, 'caches/modules-2/files-2.1/androidx.media3/media3-common', version);
const aar = readdirSync(cached).map(hash => join(cached, hash, `media3-common-${version}.aar`))
  .find(file => { try { return readFileSync(file).length > 0; } catch { return false; } });
assert(aar, 'Media3 interface artifact is missing');
const javap = join(process.env.JAVA_HOME || '/home/linuxbrew/.linuxbrew/opt/openjdk@21', 'bin/javap');
const scratch = mkdtempSync(join(tmpdir(), 'rill-audio-listeners-'));

function signatures(classpath, name) {
  const lines = execFileSync(javap, ['-p', '-s', '-classpath', classpath, name], { encoding: 'utf8' }).split('\n');
  const result = new Set();
  for (let i = 0; i < lines.length; i++) {
    const method = lines[i].match(/\s(on\w+)\(/)?.[1];
    const descriptor = lines[i + 1]?.match(/descriptor: (.+)/)?.[1];
    if (method && descriptor) result.add(`${method}${descriptor}`);
  }
  return result;
}

try {
  const common = join(scratch, 'media3-common.jar');
  writeFileSync(common, execFileSync('unzip', ['-p', aar, 'classes.jar'], { maxBuffer: 8 * 1024 * 1024 }));
  const expected = signatures(common, 'androidx.media3.common.Player$Listener');
  assert(expected.size > 30, 'Media3 callback interface was not inspected');
  const actual = signatures(join(audio, 'build/tmp/kotlin-classes/release'), 'expo.modules.audio.service.MetadataInjectingPlayer$MetadataForwardingListener');
  const missing = [...expected].filter(method => !actual.has(method));
  assert.deepEqual(missing, [], `The compiled lock-screen wrapper drops player events: ${missing.join(', ')}`);
  console.log(`Compiled Android audio wrapper forwards all ${expected.size} Media3 listener callbacks.`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
