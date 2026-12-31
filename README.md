# Synthy

Synthy plays music from your Navidrome or OpenSubsonic server on Android. Turn a favorite track into a mix, save it for the train and keep listening when the signal drops.

[Download the latest Android release](https://github.com/aaditagrawal/synthy/releases/latest) · [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.aaditagrawal.beatly%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Faaditagrawal%2Fsynthy%22%2C%22author%22%3A%22aaditagrawal%22%2C%22name%22%3A%22Synthy%22%7D)

Sign in with your server address, username and password, or choose **Try the demo server** on the welcome screen.

<img align="right" src="docs/screenshots/library-sync.png" width="205" alt="Library settings in Synthy showing sync status, cache controls and server scans">

## Take your favorites offline

Synthy keeps a searchable catalog on your phone. You can search by an artist’s initials, and a typo in a song title can still get you to the right track.

- Choose **Download** on an album or playlist to save the tracks.
- In **Settings → Downloads**, turn on **Download liked songs**. Each time you tap the heart, Synthy adds that song to your downloads. Choose **Wi-Fi only** to save mobile data.
- Once your songs are ready, switch on **Settings → Library → Offline mode**. Streaming and sync pause, and mixes draw only from the songs on your phone.

## Make a mix you can come back to

Try **Mixes → Tune mix → Rediscover** for songs you last played over a week ago. Pick 20, 50 or 100 songs, then narrow the selection to a genre or decade under **More options**. The preview tells you when you last heard each song.

Choose **Save as playlist** to keep those picks, or **Save settings as a mix** to get a fresh selection each time. To build around the song playing now, switch to **Similar** and tap **Use current song**.

Rediscover uses your listening history. You can turn on **Personalized mixes** in **Settings → Listening** independently of **Send play reports**.

<br clear="right">

## Jump to a lyric

Open **Lyrics** in Now Playing and tap a synced line to jump to that part of the song. **Share Lyrics** turns up to six lines into an image. For Japanese lyrics, choose **Romaji** or **Furigana**. Synthy downloads a dictionary on first use and generates the readings on your phone.

## Listen on the road or at home

- **Android Auto** lets you browse and play your library from the car. Gapless playback keeps live albums continuous.
- **Spatial stereo** is off by default. To widen the sound, open **Settings → Playback → Sound** and choose **Auto**, **Speakers** or **Headphones**. Auto follows your current output.
- Use **Devices** to move playback or listen together. Sign in to the same account on both players and choose **Enable on this device** on each. Open **Devices** in Now Playing, then tap a player to transfer playback or **Add** to play on both.

The Devices feature requires an optional service on your HTTPS server. Keep the receiving app open during a transfer. Each player streams separately, so Bluetooth and buffering can affect timing.

---

[Build from source](BUILDING.md) · [DM Sans license](assets/fonts/DMSans-OFL.txt) · [Lucide icons](https://lucide.dev/license) · [Japanese dictionary notices](src/player/japaneseDictionaryNotice.ts)
