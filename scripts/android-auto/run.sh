#!/usr/bin/env bash
# Run against the isolated .autoqa variant, signed with the generated project's debug key.
set -euo pipefail
: "${ANDROID_SERIAL:?Set ANDROID_SERIAL to the QA emulator serial}"
mode=${1:-signedOut}
case "$mode" in
  signedOut|playback|offline|artwork|carArtwork|controls|collections|voice|resume) ;;
  *) echo 'usage: run.sh [signedOut|playback|offline|artwork|carArtwork|controls|collections|voice|resume]' >&2; exit 2 ;;
esac
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
sdk=${ANDROID_HOME:-$HOME/Android/Sdk}
bt=$sdk/build-tools/37.0.0
jar=$sdk/platforms/android-37.0/android.jar
export JAVA_HOME="${JAVA_HOME_21:-${JAVA_HOME:-}}"
: "${JAVA_HOME:?Set JAVA_HOME_21 or JAVA_HOME to a JDK 21 installation}"
export PATH="$JAVA_HOME/bin:$PATH"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
cat > AndroidManifest.xml <<'MANIFEST'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="qa.synthy.auto">
  <uses-sdk android:minSdkVersion="28" android:targetSdkVersion="36" />
  <queries><package android:name="com.aaditagrawal.beatly.autoqa" /></queries>
  <application android:label="Synthy car protocol tests" />
  <instrumentation android:name=".UntrustedBrowserTest" android:targetPackage="qa.synthy.auto" />
  <instrumentation android:name=".BrowserTest" android:targetPackage="com.aaditagrawal.beatly.autoqa" />
</manifest>
MANIFEST
mkdir classes
javac -Xlint:-options --release 8 -classpath "$jar" -d classes "$here/BrowserTest.java" "$here/UntrustedBrowserTest.java"
"$bt/d8" --min-api 28 --lib "$jar" --output . classes/qa/synthy/auto/*.class
"$bt/aapt2" link -I "$jar" --manifest AndroidManifest.xml -o runner.apk
zip -q runner.apk classes.dex
"$bt/apksigner" sign --ks "$root/android/app/debug.keystore" --ks-pass pass:android runner.apk
adb="$sdk/platform-tools/adb"
"$adb" install -r -t runner.apk
"$adb" shell am instrument -w -e mode "$mode" qa.synthy.auto/.BrowserTest | tee result
rg -q '^INSTRUMENTATION_RESULT: result=PASS' result
if [[ "$mode" == signedOut ]]; then
  "$adb" shell am instrument -w qa.synthy.auto/.UntrustedBrowserTest | tee result
  rg -q '^INSTRUMENTATION_RESULT: result=PASS' result
fi
