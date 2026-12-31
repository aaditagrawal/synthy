<p align="center">
  <img src="assets/images/icon.png" width="96" height="96" alt="Synthy app icon">
</p>
<h1 align="center">Synthy</h1>
<p align="center">Your self-hosted music library on Android.</p>

## Why

A big music library should be easy to search, and a spotty connection shouldn't end an album. Synthy keeps the library index on your phone and can play saved music offline.

## What

- Browse, search, and play music from Navidrome or another OpenSubsonic server.
- Take albums and playlists offline, build mixes, and play albums gaplessly.
- Follow synced lyrics with optional reading aids or control playback in Android Auto.

## Install

[Download the APK](https://github.com/aaditagrawal/synthy/releases/latest) · [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.aaditagrawal.beatly%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Faaditagrawal%2Fsynthy%22%2C%22author%22%3A%22aaditagrawal%22%2C%22name%22%3A%22Synthy%22%7D)

Open Synthy and enter your server address, or try the Navidrome demo.

## Spatial stereo

On Android, open **Settings → Playback → Sound → Spatial stereo** to widen stereo playback. It starts **Off**. Choose **Auto** to follow the active audio output, or choose **Speakers** or **Headphones** yourself. Auto uses a subtle effect for unrecognized Bluetooth devices and leaves HDMI audio alone. Mono and multichannel audio pass through unchanged.

Changes apply while you listen, including to downloaded songs and live radio. Synthy saves the choice on this device across accounts. Each device keeps its own setting when you move playback or listen together.

## Devices

Open the device button in Now Playing or choose **Devices** under playback settings. Select **Enable on this device** on each player signed in with the same account. Tap the mini player to see the song, seek through it or pause playback on the named output.

Tap a destination to move playback. The source keeps playing until the destination confirms playback. Choose **Add** to listen together or **Remove** to drop one output. You can change the group while paused and press Play once to resume together. If the phone has music playing separately, use **Pause here** first.

The optional Devices service must be available on the same HTTPS server at `/__connect/v1/capabilities`. Devices is off by default. Regular Navidrome and OpenSubsonic playback still works without it. Each output fetches its own stream. Keep the receiving app open when transferring. Bluetooth, background restrictions and buffering may affect group timing.

## Develop

Synthy uses Expo SDK 58, React Native, and Bun. Run `bun install --frozen-lockfile`, then `bun run android` with an Android SDK and a device or emulator.

```sh
scripts/heavy.sh bunx expo lint
scripts/heavy.sh bunx tsc --noEmit
scripts/heavy.sh bun test
```
