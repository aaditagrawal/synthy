#!/usr/bin/env -S uv run --no-project python
"""Read disposable Navidrome metadata and emit route cases, never credentials."""
import hashlib
import json
import os
import secrets
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

STATE = Path("/tmp/beatly-qa")


def get(method, **params):
    salt = secrets.token_hex(12)
    token = hashlib.md5((os.environ["ND_TEST_PASSWORD"] + salt).encode()).hexdigest()
    data = urlencode({
        "u": os.environ["ND_TEST_USER"], "t": token, "s": salt,
        "v": "1.16.1", "c": "beatly-qa", "f": "json", **params,
    }).encode()
    # POST keeps authentication out of URLs. Only this hardcoded host/port is used.
    request = Request(f"http://127.0.0.1:4545/rest/{method}.view", data=data)
    with urlopen(request, timeout=30) as response:
        result = json.load(response)["subsonic-response"]
    if result.get("status") != "ok":
        raise ValueError(f"Fixture endpoint {method} failed")
    return result


def first(values, key="id"):
    return quote(str(values[0][key]), safe="") if values else "qa-missing-fixture"


def main():
    try:
        albums = get("getAlbumList2", type="newest", size=1).get("albumList2", {}).get("album", [])
        songs = get("getRandomSongs", size=1).get("randomSongs", {}).get("song", [])
        playlists = get("getPlaylists").get("playlists", {}).get("playlist", [])
        genres = get("getGenres").get("genres", {}).get("genre", [])
        song = songs[0] if songs else {}
        album = first(albums)
        artist = quote(str(song.get("artistId", "qa-missing-fixture")), safe="")
        playlist = first(playlists)
        genre = first(genres, "value")
    except (HTTPError, URLError, ValueError, KeyError, OSError):
        sys.exit("Fixture metadata unavailable. Check the :4545 container and /tmp/shear-nd-test.env.")
    routes = [
        ("welcome", "welcome"), ("login", "login"),
        ("home", ""), ("search", "search"), ("library", "library"), ("profile", "profile"),
        ("player", "player"), ("queue", "queue"), ("album", f"album/{album}"),
        ("artist", f"artist/{artist}"), ("playlist", f"playlist/{playlist}"),
        ("genre", f"genre/{genre}"), ("liked", "liked"), ("downloads", "downloads"),
        ("history", "history"), ("mixes", "mixes"), ("notifications", "notifications"),
        ("settings", "settings"), ("playlist-picker", "playlist-picker"),
    ]
    routes += [(f"browse-{kind}", f"browse/{kind}") for kind in ["trending", "recent", "newest", "playlists"]]
    routes += [(f"settings-{section}", f"settings/{section}") for section in [
        "account", "playback", "downloads", "listening", "library", "storage", "about",
    ]]
    STATE.mkdir(exist_ok=True)
    (STATE / "fixture-ids.json").write_text(json.dumps({
        "album": album, "artist": artist, "playlist": playlist, "genre": genre,
        "song": song.get("id"), "playlistAvailable": bool(playlists),
    }, indent=2) + "\n")
    for label, path in routes:
        print(f"{label}\tbeatly://{path}")


if __name__ == "__main__":
    main()
