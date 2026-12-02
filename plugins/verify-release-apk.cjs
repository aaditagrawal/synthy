// Read-only artifact checks. Run with Bun; no device or server access.
const { strict: assert } = require('node:assert');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const [apk, version, abiList, root] = process.argv.slice(2);
assert(apk && version && abiList && root, 'Usage: verify-release-apk.cjs APK VERSION-CODE ABIS PROJECT_ROOT');
const tools = join(process.env.ANDROID_HOME || join(process.env.HOME, 'Android/Sdk'), 'build-tools/37.0.0');
function run(command, args, binary = false) {
  return execFileSync(command, args, { encoding: binary ? undefined : 'utf8', maxBuffer: 64 * 1024 * 1024 });
}
const badging = run(join(tools, 'aapt2'), ['dump', 'badging', apk]);
const manifest = run(join(tools, 'aapt2'), ['dump', 'xmltree', apk, '--file', 'AndroidManifest.xml']);
const signature = run(join(tools, 'apksigner'), ['verify', '--verbose', '--print-certs', apk]);
const entries = run('unzip', ['-Z1', apk]).trim().split('\n');
const expectedVersion = version.match(/^(.*)-(\d+)$/);
assert(expectedVersion, 'Expected VERSION-CODE');
assert(badging.includes("package: name='com.aaditagrawal.beatly'"), 'Wrong Android package');
assert(badging.includes("application-label:'Synthy'"), 'Generated Android display name is stale');
assert(badging.includes(`versionCode='${expectedVersion[2]}'`), 'Generated Android versionCode is stale; regenerate in an allowed checkout');
assert(badging.includes(`versionName='${expectedVersion[1]}'`), 'Generated Android versionName is stale; regenerate in an allowed checkout');
assert(badging.includes("minSdkVersion:'24'"), 'Unexpected minSdk');
assert(badging.includes("targetSdkVersion:'36'"), 'Unexpected targetSdk');
assert(!badging.includes('android.permission.RECORD_AUDIO'), 'Microphone permission must be absent');
for (const permission of ['INTERNET', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK']) {
  assert(badging.includes(`android.permission.${permission}'`), `Missing permission ${permission}`);
}
assert(/:allowBackup\([^\n]*\)=false/.test(manifest), 'allowBackup must be false');
assert(/:usesCleartextTraffic\([^\n]*\)=true/.test(manifest), 'LAN cleartext access must be allowed');
assert(!/:debuggable\([^\n]*\)=true/.test(manifest), 'Release must not be debuggable');
assert(!/expo\.modules\.(devlauncher|devmenu)/i.test(manifest), 'Development launcher/menu must not be registered');
const service = manifest.split(/E: service/).slice(1)
  .map(part => part.split(/E: (?:activity|provider|receiver|service)/)[0])
  .find(part => part.includes('expo.modules.audio.service.AudioControlsService'));
assert(service && /:foregroundServiceType\([^\n]*\)=0x00000002/.test(service), 'Missing mediaPlayback foreground service');
assert(/:exported\([^\n]*\)=true/.test(service), 'Android Auto must be able to bind to the media service');
for (const action of ['androidx.media3.session.MediaLibraryService', 'android.media.browse.MediaBrowserService']) {
  assert(service.includes(`"${action}"`), `Missing media browse action ${action}`);
}
// The release resource shrinker can rename the XML file inside the APK.
const resources = run(join(tools, 'aapt2'), ['dump', 'resources', apk]);
const descriptor = resources.match(/resource (0x[\da-f]+) xml\/automotive_app_desc\s+\(\) \(file\) (\S+) type=XML/);
assert(descriptor, 'Missing Android Auto media descriptor');
const autoMetadata = manifest.split('E: meta-data').slice(1)
  .map(part => part.split('E: ')[0]).find(part => part.includes('"com.google.android.gms.car.application"'));
assert(autoMetadata?.includes(`=@${descriptor[1]}`), 'Android Auto metadata must reference the media descriptor');
const carXml = run(join(tools, 'aapt2'), ['dump', 'xmltree', apk, '--file', descriptor[2]]);
assert(/E: automotiveApp\b[\s\S]+E: uses\b[\s\S]+A: name="media"/.test(carXml), 'Android Auto media capability missing');
for (const scheme of ['v2', 'v3']) {
  assert(new RegExp(`Verified using ${scheme} scheme[^\n]*: true`).test(signature), `Missing ${scheme} signature`);
}
assert(/^Number of signers: 1$/m.test(signature), 'APK must have one signer');
const certificates = [...new Set([...signature.matchAll(/certificate SHA-256 digest: ([a-f0-9]+)/gi)].map((match) => match[1].toLowerCase()))];
assert.equal(certificates.length, 1, 'All signing schemes must use the same certificate');
const cert = certificates[0];
assert.equal(cert, '3b7a5b55763a77c73ece9b9c23545c020566bbf705492c755db08687ed02447a', 'Wrong signing certificate');
const abis = [...new Set(entries.filter((entry) => /^lib\/[^/]+\/[^/]+\.so$/.test(entry)).map((entry) => entry.split('/')[1]))].sort();
assert.deepEqual(abis, abiList.split(',').sort(), 'APK ABI coverage differs from requested architectures');
for (const abi of abis) assert(entries.some((entry) => entry.startsWith(`lib/${abi}/libhermes`) && entry.endsWith('.so')), `Missing Hermes for ${abi}`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fonts = ['DMSans_300Light.ttf', 'DMSans_400Regular.ttf', 'DMSans_500Medium.ttf', 'DMSans_600SemiBold.ttf', 'DMSans_700Bold.ttf'];
for (const font of fonts) {
  const bundled = run('unzip', ['-p', apk, `assets/fonts/${font}`], true);
  assert.equal(sha256(bundled), sha256(readFileSync(join(root, 'assets/fonts', font))), `Missing or changed embedded font ${font}`);
}
const bundle = run('unzip', ['-p', apk, 'assets/index.android.bundle'], true);
assert.equal(bundle.subarray(0, 8).toString('hex'), 'c61fbc03c103191f', 'Embedded JavaScript is not Hermes bytecode');
run(join(tools, 'zipalign'), ['-c', '-P', '16', '4', apk]);
writeFileSync(`${apk}.manifest.txt`, manifest);
console.log(JSON.stringify({
  package: 'com.aaditagrawal.beatly', displayName: 'Synthy', versionName: expectedVersion[1], versionCode: Number(expectedVersion[2]),
  minSdk: 24, targetSdk: 36, abis, signatureV2: true, signatureV3: true, certificateSha256: cert,
  debuggable: false, allowBackup: false, usesCleartextTraffic: true, recordAudio: false,
  mediaPlaybackService: true, androidAutoMedia: true, fonts, hermesMagic: bundle.subarray(0, 8).toString('hex'),
  hermesBundleBytes: bundle.length, zipAlignment16KiB: true,
  sizeBytes: statSync(apk).size, sha256: sha256(readFileSync(apk)),
  permissions: [...badging.matchAll(/uses-permission(?:-sdk-\d+)?: name='([^']+)'/g)].map((match) => match[1]),
}, null, 2));
