"""Time the visible Settings row press to the fully rendered Music Library label.

Input: 1080x2400 QA recordings with default font size, plus one verified reference
recording ending on Library settings. Uses real video timestamps for variable-rate capture.
"""
import argparse
import json
import subprocess
from pathlib import Path

WIDTH, HEIGHT = 270, 600


def frames(path):
    meta = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height:frame=best_effort_timestamp_time", "-of", "json", path,
    ])
    probe = json.loads(meta)
    if probe["streams"][0] != {"width": 1080, "height": 2400}:
        raise ValueError(f"Unexpected layout in {path}")
    stamps = [float(frame["best_effort_timestamp_time"]) for frame in probe["frames"]]
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", path, "-vf", f"scale={WIDTH}:{HEIGHT}",
        "-enc_time_base", "1:1000000", "-fps_mode", "passthrough",
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ])
    size = WIDTH * HEIGHT
    if len(raw) != len(stamps) * size:
        raise ValueError(f"Video timestamp count disagrees with decoded frames in {path}")
    return [(t, raw[i*size:(i+1)*size]) for i, t in enumerate(stamps)]


def region(frame, left, top, right, bottom):
    return b"".join(frame[y * WIDTH + left:y * WIDTH + right] for y in range(top, bottom))


def letters(frame):
    pixels = region(frame, 193, 116, 252, 129)
    return {i for i, value in enumerate(pixels) if value > 82}


def measure(path, target):
    movie = frames(path)
    initial = region(movie[0][1], 20, 335, 248, 355)
    pressed = None
    shown = None
    for stamp, frame in movie:
        row = region(frame, 20, 335, 248, 355)
        if pressed is None and sum(abs(a-b) > 5 for a, b in zip(row, initial)) > len(row) / 2:
            pressed = stamp
        glyphs = letters(frame)
        if len(glyphs & target) >= 0.90 * len(glyphs | target):
            if pressed is None:
                raise ValueError(f"Folder label visible before row press in {path}")
            shown = stamp
            break
    if pressed is None or shown is None:
        raise ValueError(f"Missing row press or folder label in {path}")
    return {"run": path.stem, "rowFeedbackMs": round(1000 * pressed),
            "folderVisibleMs": round(1000 * shown), "elapsedMs": round(1000 * (shown - pressed))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("recordings", nargs="+", type=Path)
    args = parser.parse_args()
    target = letters(frames(args.reference)[-1][1])
    if len(target) < 20:
        raise ValueError("Reference frame is missing the expected folder label")
    print(json.dumps([measure(path, target) for path in args.recordings], indent=2))
