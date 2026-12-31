#!/usr/bin/env -S uv run --no-project
# /// script
# requires-python = ">=3.11"
# dependencies = ["deflate==0.9.0", "javaproperties==0.8.2"]
# ///
"""Tighten an already signed Gradle APK. Retain exactly the same files and storage methods."""

import argparse
import os
import struct
import subprocess
import tempfile
from contextlib import nullcontext
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

import deflate
import javaproperties


def check_signer(signer: Path, apk: Path, certificate: str) -> None:
    result = subprocess.run(
        [signer, "verify", "--verbose", "--print-certs", apk],
        capture_output=True,
        text=True,
        check=True,
    )
    lines = result.stdout.splitlines()
    if "Number of signers: 1" not in lines or not any(
        line.endswith(f"certificate SHA-256 digest: {certificate}") for line in lines
    ):
        raise ValueError("Unexpected APK signer")


def compressed_bytes(archive: ZipFile, entry: ZipInfo) -> bytes:
    fp = archive.fp
    fp.seek(entry.header_offset)
    header = fp.read(30)
    if header[:4] != b"PK\x03\x04":
        raise ValueError(f"Invalid ZIP header for {entry.filename}")
    name_size, extra_size = struct.unpack_from("<HH", header, 26)
    fp.seek(name_size + extra_size, os.SEEK_CUR)
    return fp.read(entry.compress_size)


def recompress(source: Path, output: Path, zopfli: Path | None = None) -> None:
    deflate_savings = zopfli_savings = 0
    with (
        ZipFile(source) as src,
        ZipFile(output, "x", allowZip64=False) as out,
        ZipFile(zopfli) if zopfli else nullcontext() as alternative,
    ):
        for entry in src.infolist():
            name = entry.filename
            if name in out.NameToInfo or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
                raise ValueError(f"Unexpected ZIP entry {name}")
            data = compressed_bytes(src, entry)
            if entry.compress_type == ZIP_DEFLATED:
                raw = src.read(entry)
                data = min(data, deflate.deflate_compress(raw, 12), key=len)
                deflate_savings += entry.compress_size - len(data)
                if alternative:
                    other = alternative.getinfo(name)
                    if other.compress_type == ZIP_DEFLATED and other.compress_size < len(data):
                        zopfli_savings += len(data) - other.compress_size
                        data = compressed_bytes(alternative, other)
            # zipfile has no public writer for pre-compressed streams. Rebuild the local
            # header, then let zipfile generate the central directory and end record.
            item = ZipInfo(name, entry.date_time)
            item.compress_type, item.CRC = entry.compress_type, entry.CRC
            item.file_size, item.compress_size = entry.file_size, len(data)
            item.create_system, item.external_attr = entry.create_system, entry.external_attr
            item.header_offset = out.fp.tell()
            out.fp.write(item.FileHeader())
            out.fp.write(data)
            out.filelist.append(item)
            out.NameToInfo[name] = item
            out.start_dir = out.fp.tell()
    print(f"DEFLATE saved {deflate_savings:,} bytes. Zopfli saved {zopfli_savings:,} more.")


def verify_payloads(source: Path, candidate: Path) -> None:
    with ZipFile(source) as before, ZipFile(candidate) as after:
        if before.namelist() != after.namelist():
            raise ValueError("APK entries changed")
        for entry in before.infolist():
            other = after.getinfo(entry.filename)
            if entry.compress_type != other.compress_type or before.read(entry) != after.read(other):
                raise ValueError(f"APK payload changed: {entry.filename}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--certificate", required=True, help="Required release certificate SHA-256")
    parser.add_argument("--zopfli", action="store_true", help="Also try the SDK's slower Zopfli encoder")
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("Keep Gradle's original APK separate")
    tools = Path(os.environ["ANDROID_HOME"]) / "build-tools/37.0.0"
    align, signer = tools / "zipalign", tools / "apksigner"
    check_signer(signer, args.source, args.certificate)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
        work = Path(directory)
        zopfli = work / "zopfli.zip" if args.zopfli else None
        if zopfli:
            subprocess.run([align, "-z", "-P", "16", "4", args.source, zopfli], check=True)
        recompress(args.source, work / "tight.zip", zopfli)
        aligned, signed = work / "aligned.zip", work / "signed.apk"
        subprocess.run([align, "-P", "16", "4", work / "tight.zip", aligned], check=True)
        verify_payloads(args.source, aligned)
        with Path(os.environ["BEATLY_SIGNING_PROPERTIES"]).open("rb") as fp:
            key = javaproperties.load(fp)
        store = Path(__file__).resolve().parents[1] / "android/app" / key["storeFile"]
        # Keep both passwords out of the process arguments, environment and build log.
        subprocess.run(
            [
                signer,
                "sign",
                "--ks",
                store,
                "--ks-key-alias",
                key["keyAlias"],
                "--ks-pass",
                "stdin",
                "--key-pass",
                "stdin",
                "--v1-signing-enabled",
                "false",
                "--v2-signing-enabled",
                "true",
                "--v3-signing-enabled",
                "true",
                "--v4-signing-enabled",
                "false",
                "--out",
                signed,
                aligned,
            ],
            input=f"{key['storePassword']}\n{key['keyPassword']}\n",
            text=True,
            check=True,
        )
        check_signer(signer, signed, args.certificate)
        subprocess.run([align, "-c", "-P", "16", "4", signed], check=True)
        verify_payloads(args.source, signed)
        saved = args.source.stat().st_size - signed.stat().st_size
        if saved <= 0:
            raise ValueError("Optimized output is not smaller")
        signed.replace(args.output)
        print(f"Verified identical APK payloads. Saved {saved:,} bytes.")


if __name__ == "__main__":
    main()
