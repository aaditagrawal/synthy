#!/usr/bin/env bash
# Build and verify a signed Android APK in a separate output directory.
# Usage: scripts/build-android.sh [--abis arm64-v8a,x86_64] [--packaging compressed|mapped] [--skip-prebuild|--prebuild] [--zopfli]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ABIS="armeabi-v7a,arm64-v8a,x86,x86_64"
PREBUILD=0
PACKAGING=compressed
OPTIMIZE_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --abis)
      [[ $# -ge 2 && -n "$2" ]] || { echo '--abis needs a comma-separated list.' >&2; exit 2; }
      ABIS="$2"; shift 2 ;;
    --skip-prebuild) PREBUILD=0; shift ;;
    --packaging)
      [[ $# -ge 2 && ( "$2" == compressed || "$2" == mapped ) ]] || { echo '--packaging needs compressed or mapped.' >&2; exit 2; }
      PACKAGING="$2"; shift 2 ;;
    --prebuild) PREBUILD=1; shift ;;
    --zopfli) OPTIMIZE_ARGS+=(--zopfli); shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
IFS=',' read -r -a ABI_LIST <<< "$ABIS"
for abi in "${ABI_LIST[@]}"; do
  case "$abi" in armeabi-v7a|arm64-v8a|x86|x86_64) ;; *) echo "Unsupported ABI: $abi" >&2; exit 2 ;; esac
done

export JAVA_HOME="${JAVA_HOME_21:-${JAVA_HOME:-}}"
: "${JAVA_HOME:?Set JAVA_HOME_21 or JAVA_HOME to a JDK 21 installation}"
export PATH="$JAVA_HOME/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export NODE_ENV=production

export BEATLY_RELEASE_BUILD_DIR="${BEATLY_RELEASE_BUILD_DIR:-$ROOT/artifacts/android-release}"
export BEATLY_SIGNING_PROPERTIES="${BEATLY_SIGNING_PROPERTIES:-$HOME/.local/share/beatly/signing/keystore.properties}"
[[ "$BEATLY_RELEASE_BUILD_DIR" = /* ]] || { echo 'BEATLY_RELEASE_BUILD_DIR must be absolute.' >&2; exit 2; }
[[ -x "$JAVA_HOME/bin/javac" ]] || { echo "JDK with javac required at $JAVA_HOME" >&2; exit 1; }
[[ -f "$BEATLY_SIGNING_PROPERTIES" ]] || {
  echo 'Restore the original Synthy signing properties and key. Do not generate a replacement.' >&2; exit 1;
}
BUILD_TOOLS="$ANDROID_HOME/build-tools/37.0.0"
[[ -x "$BUILD_TOOLS/apksigner" ]] || { echo "Missing apksigner in $BUILD_TOOLS" >&2; exit 1; }

mkdir -p "$ROOT/artifacts" "$BEATLY_RELEASE_BUILD_DIR"
# Serialize native compilation and shared code generation.
exec 8>/tmp/beatly-qa-build.lock
flock -w 1800 8 || { echo 'Another Synthy native build is still running.' >&2; exit 1; }

cd "$ROOT"
if [[ "$PREBUILD" == 1 ]]; then
  bunx expo prebuild -p android --no-install
fi
[[ -x android/gradlew ]] || { echo 'Android project missing. Generate it in an isolated release checkout first.' >&2; exit 1; }
VERSION="$(node -e 'const c=require("expo/config").getConfig(process.cwd()).exp; console.log(c.version+"-"+c.android.versionCode)')"
SUFFIX=""
if [[ "$ABIS" != 'armeabi-v7a,arm64-v8a,x86,x86_64' ]]; then SUFFIX="-${ABIS//,/_}"; fi
if [[ "$PACKAGING" == mapped ]]; then SUFFIX="$SUFFIX-mapped"; fi
LEGACY_PACKAGING=true
if [[ "$PACKAGING" == mapped ]]; then LEGACY_PACKAGING=false; fi
OUT="$ROOT/artifacts/Synthy-$VERSION$SUFFIX.apk"
LOG="$OUT.build.log"
(
  cd android
  ./gradlew :app:assembleRelease -PreactNativeArchitectures="$ABIS" -Pexpo.useLegacyPackaging="$LEGACY_PACKAGING" --max-workers=2 --no-daemon \
    --init-script "$ROOT/plugins/release-build.init.gradle" \
    --project-cache-dir "$BEATLY_RELEASE_BUILD_DIR/gradle-cache" \
    --console=plain -Dorg.gradle.jvmargs='-Xmx3g -XX:MaxMetaspaceSize=1g'
) 2>&1 | tee "$LOG"

APK="$BEATLY_RELEASE_BUILD_DIR/app/outputs/apk/release/app-release.apk"
[[ -f "$APK" ]] || { echo "Expected APK missing: $APK" >&2; exit 1; }
bun "$ROOT/scripts/check-audio-listeners.cjs" | tee "$OUT.audio-listeners.txt"
EXPECTED_CERT='3b7a5b55763a77c73ece9b9c23545c020566bbf705492c755db08687ed02447a'
if [[ "$PACKAGING" == compressed ]]; then
  # Keep Gradle's signed output intact. Only the smaller, independently checked APK is exported.
  OPTIMIZED="$BEATLY_RELEASE_BUILD_DIR/optimized-release.apk"
  uv run --no-project "$ROOT/scripts/optimize-apk.py" "$APK" "$OPTIMIZED" \
    --certificate "$EXPECTED_CERT" "${OPTIMIZE_ARGS[@]}" | tee -a "$LOG"
  APK="$OPTIMIZED"
fi
"$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$APK" > "$OUT.signature.txt"
grep -Fq 'Verified using v2 scheme (APK Signature Scheme v2): true' "$OUT.signature.txt" || {
  echo 'APK is missing its required v2 signature.' >&2; exit 1;
}
grep -Fq 'Verified using v3 scheme (APK Signature Scheme v3): true' "$OUT.signature.txt" || {
  echo 'APK is missing its required v3 signature.' >&2; exit 1;
}
grep -Fqi "certificate SHA-256 digest: $EXPECTED_CERT" "$OUT.signature.txt" || {
  echo 'APK certificate does not match the published Synthy key.' >&2; exit 1;
}
bun "$ROOT/plugins/verify-release-apk.cjs" "$APK" "$VERSION" "$ABIS" "$ROOT" > "$OUT.verification.json"
uv run --no-project "$ROOT/scripts/apk-size.py" "$APK" > "$OUT.size.json"
cp "$APK" "$OUT"
cp "$APK.manifest.txt" "$OUT.manifest.txt"
"$BUILD_TOOLS/aapt2" dump badging "$OUT" > "$OUT.badging.txt"
(cd "${OUT%/*}" && sha256sum -- "${OUT##*/}") | tee "$OUT.sha256"
stat -c 'APK size: %s bytes' "$OUT"
cat "$OUT.signature.txt"
echo "$OUT"
