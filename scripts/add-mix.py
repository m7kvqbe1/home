#!/usr/bin/env python3
"""Turn a Crate mix folder into a mix page for the blog.

Usage: python3 scripts/add-mix.py ~/.crate/mixes/<mix id> [--slug SLUG] [--mixcloud /user/show/]

Writes data/mixes/<slug>.json (the tracklist, rewritten every run) and
content/mixes/<slug>.md (the page, only written if it doesn't exist yet).
Only the fields the page shows are copied, so file paths never leave the machine.
"""

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def slugify(text):
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")


def transition(entry):
    if entry is None:
        return None
    return {"label": entry["label"], "bars": entry["bars"]}


def tracklist(mix):
    incoming = {t["index"] + 1: t for t in mix["transitions"]}
    return [
        {
            "start": round(track["start"], 1),
            "artist": track["artist"],
            "title": track["title"],
            "key": track["played_key"],
            "bpm": round(track["tempo"], 1),
            "transition": transition(incoming.get(track["index"])),
        }
        for track in mix["tracks"]
    ]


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

    mix = json.loads((args.folder.expanduser() / "mix.json").read_text())
    slug = args.slug or slugify(mix["name"])
    data_file = ROOT / "data" / "mixes" / f"{slug}.json"
    page_file = ROOT / "content" / "mixes" / f"{slug}.md"

    if data_file.exists() and json.loads(data_file.read_text())["id"] != mix["id"]:
        sys.exit(f"{data_file.relative_to(ROOT)} belongs to another mix; pass --slug to pick a new name")

    data = {"id": mix["id"], "seconds": round(mix["seconds"], 1), "tracks": tracklist(mix)}
    data_file.parent.mkdir(parents=True, exist_ok=True)
    data_file.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    print(f"wrote {data_file.relative_to(ROOT)}")

    if page_file.exists():
        print(f"kept {page_file.relative_to(ROOT)}")
        return
    page_file.parent.mkdir(parents=True, exist_ok=True)
    page_file.write_text(page(mix, args.mixcloud))
    print(f"wrote {page_file.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
