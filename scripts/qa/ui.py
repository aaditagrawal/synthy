#!/usr/bin/env -S uv run --no-project python
"""Stdlib-only Android hierarchy queries and stdin-based ASCII input."""
import argparse
import json
import re
import shlex
import subprocess
import sys
import xml.etree.ElementTree as ET


def nodes(xml):
    root = ET.fromstring(xml)
    for node in root.iter("node"):
        attrs = dict(node.attrib)
        if attrs.get("password") == "true":
            attrs["text"] = "[redacted]"
        values = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", attrs.get("bounds", ""))
        if not values:
            continue
        x1, y1, x2, y2 = map(int, values.groups())
        if x2 <= x1 or y2 <= y1:
            continue
        yield {
            "text": attrs.get("text", ""),
            "desc": attrs.get("content-desc", ""),
            "id": attrs.get("resource-id", ""),
            "class": attrs.get("class", ""),
            "bounds": [x1, y1, x2, y2],
            "center": [(x1 + x2) // 2, (y1 + y2) // 2],
            "clickable": attrs.get("clickable") == "true",
            "enabled": attrs.get("enabled") == "true",
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["redact", "list", "find", "type"])
    parser.add_argument("--by", choices=["text", "desc", "id", "class"], default="text")
    parser.add_argument("--value", default="")
    parser.add_argument("--contains", action="store_true")
    parser.add_argument("--index", type=int, default=0)
    parser.add_argument("--adb")
    parser.add_argument("--serial")
    parser.add_argument("--clear", action="store_true")
    parser.add_argument("--equals", help="Require the selected element's text to equal this value")
    args = parser.parse_args()
    data = sys.stdin.read()
    if args.mode != "type":
        try:
            ET.fromstring(data)
        except ET.ParseError:
            parser.exit(1, "No valid Android UI hierarchy was returned. Retry when the screen is idle.\n")
    if args.mode == "type":
        # ADB's input text implements %s as space and accepts printable ASCII only.
        # Send characters individually so literal %s and shell punctuation survive.
        if any(ord(char) < 32 or ord(char) > 126 for char in data):
            parser.exit(2, "ADB input supports printable ASCII only; input was not sent.\n")
        commands = []
        if args.clear:
            commands += ["input keycombination 113 29", "input keyevent 67"]
        for char in data:
            commands.append("input keyevent 62" if char == " " else f"input text {shlex.quote(char)}")
        try:
            subprocess.run(
                [args.adb, "-s", args.serial, "shell", "-T"],
                input="\n".join(commands) + "\n",
                text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=120, check=True,
            )
        except (subprocess.SubprocessError, OSError):
            parser.exit(1, "ADB typing failed. Input was omitted from diagnostics.\n")
        return
    if args.mode == "redact":
        root = ET.fromstring(data)
        for node in root.iter("node"):
            if node.get("password") == "true":
                node.set("text", "[redacted]")
        print(ET.tostring(root, encoding="unicode"))
        return
    items = list(nodes(data))
    if args.mode == "list":
        print(json.dumps(items, indent=2, ensure_ascii=False))
        return
    query = args.value.casefold()
    matches = [item for item in items if
               (query in item[args.by].casefold() if args.contains else query == item[args.by].casefold())]
    try:
        item = matches[args.index]
    except IndexError:
        parser.exit(1, f"No visible element matched {args.by} at index {args.index}.\n")
    if args.equals is not None and item["text"] != args.equals:
        parser.exit(1, "Selected field did not contain the expected value.\n")
    print(*item["center"], *item["bounds"])


if __name__ == "__main__":
    main()
