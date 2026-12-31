#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=2"]
# ///
"""Turn a Crate mix folder into a mix page for the blog.

Usage: uv run scripts/add-mix.py ~/.crate/mixes/<mix id> [--slug SLUG] [--mixcloud /user/show/]

Writes data/mixes/<slug>.json (the tracklist, rewritten every run),
static/waveforms/<slug>.bin (a three-band waveform, rewritten every run) and
content/mixes/<slug>.md (the page, only written if it doesn't exist yet).
Only the fields the page shows are copied, so file paths never leave the machine,
and the waveform keeps ten loudness values a second per band, never the audio.
"""

import argparse
import json
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
FPS = 10
RATE = 12000
EDGES_HZ = (20, 180, 2500, RATE // 2)


def slugify(text):
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")


def transition(entry):
    if entry is None:
        return None
    return {
        "label": entry["label"],
        "bars": entry["bars"],
        "from": round(entry["origin"], 1),
        "to": round(entry["end"], 1),
    }


def tracklist(mix):
    incoming = {t["index"] + 1: t for t in mix["transitions"]}
    return [
        {
            "start": round(track["start"], 1),
            "artist": track["artist"],
            "title": track["title"],
            "key": track["played_key"],
            "bpm": round(track["tempo"], 1),
            "energy": round(track["energy"], 3),
            "phase": track["phase"],
            "transition": transition(incoming.get(track["index"])),
        }
        for track in mix["tracks"]
    ]


def band_levels(audio):
    command = ["ffmpeg", "-v", "error", "-i", str(audio), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"]
    samples = np.frombuffer(subprocess.run(command, capture_output=True, check=True).stdout, dtype="<f4")
    size = RATE // FPS
    frames = samples[: len(samples) // size * size].reshape(-1, size)
    power = np.abs(np.fft.rfft(frames * np.hanning(size), axis=1)) ** 2
    hz = np.fft.rfftfreq(size, 1 / RATE)
    bands = [power[:, (hz >= low) & (hz < high)].sum(axis=1) for low, high in zip(EDGES_HZ, EDGES_HZ[1:])]
    return np.sqrt(np.stack(bands, axis=1))


def waveform(levels):
    ceiling = np.percentile(levels, 99.5, axis=0)
    scaled = np.clip(levels / np.maximum(ceiling, 1e-9), 0, 1) ** 0.75
    return np.round(scaled * 255).astype(np.uint8)


def data_json(data):
    tracks = ",\n".join(f"    {json.dumps(track, ensure_ascii=False)}" for track in data["tracks"])
    head = {key: value for key, value in data.items() if key != "tracks"}
    fields = ",\n".join(f"  {json.dumps(key)}: {json.dumps(value)}" for key, value in head.items())
    return f'{{\n{fields},\n  "tracks": [\n{tracks}\n  ]\n}}\n'


def page(mix, mixcloud):
    return "\n".join(
        [
            "+++",
            f"title = {json.dumps(mix['name'], ensure_ascii=False)}",
            f"date = {mix['created']}",
            f"mixcloud = {json.dumps(mixcloud)}",
            "+++",
            "",
        ]
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path, help="a Crate mix folder containing mix.json")
    parser.add_argument("--slug", help="page name in the URL (default: from the mix name)")
    parser.add_argument("--mixcloud", default="", help="Mixcloud show key, e.g. /m7kvqbe1/crate-mix-01-house/")
    args = parser.parse_args()

    folder = args.folder.expanduser()
    mix = json.loads((folder / "mix.json").read_text())
    slug = args.slug or slugify(mix["name"])
    data_file = ROOT / "data" / "mixes" / f"{slug}.json"
    wave_file = ROOT / "static" / "waveforms" / f"{slug}.bin"
    page_file = ROOT / "content" / "mixes" / f"{slug}.md"

    if data_file.exists() and json.loads(data_file.read_text())["id"] != mix["id"]:
        sys.exit(f"{data_file.relative_to(ROOT)} belongs to another mix; pass --slug to pick a new name")

    wave = waveform(band_levels(folder / mix["file"]))
    wave_file.parent.mkdir(parents=True, exist_ok=True)
    wave_file.write_bytes(wave.tobytes())
    print(f"wrote {wave_file.relative_to(ROOT)}")

    data = {
        "id": mix["id"],
        "seconds": round(mix["seconds"], 1),
        "waveform": {"fps": FPS, "frames": len(wave)},
        "tracks": tracklist(mix),
    }
    data_file.parent.mkdir(parents=True, exist_ok=True)
    data_file.write_text(data_json(data))
    print(f"wrote {data_file.relative_to(ROOT)}")

    if page_file.exists():
        print(f"kept {page_file.relative_to(ROOT)}")
        return
    page_file.parent.mkdir(parents=True, exist_ok=True)
    page_file.write_text(page(mix, args.mixcloud))
    print(f"wrote {page_file.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
