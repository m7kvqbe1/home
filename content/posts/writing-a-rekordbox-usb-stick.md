+++
title = 'Writing a Rekordbox USB Stick Without Rekordbox'
date = 2026-12-18T10:00:00+00:00
draft = true
+++

In the [last post](/posts/sorting-a-record-collection-by-sound/) [Crate](https://m7kvqbe1.github.io/crate/) sorted my library into crates. That's only useful if the crates end up somewhere I can play them, and for me that means a USB stick in my XDJ-700.

This started before Crate existed. I'd asked [Claude Code](https://www.anthropic.com/claude-code) to get a folder of tracks onto a drive for the decks, and the first thing it found was that the XDJ-700 can't read exFAT, so the drive needed a FAT32 partition, and it had to come first because older players only look at the first one. The second thing was less fixable: a plain folder of MP3s isn't really what a Pioneer player wants. It wants a rekordbox export, with a database for browsing and per-track files for the beat grid and waveform. Normally only rekordbox writes those.

A few days later, when we turned Crate into a Mac app, one of the questions was whether to stop at exporting a rekordbox XML file or to write the stick directly. I said write it. This post is how that works, and how you build confidence in a binary format nobody documents for you.

![Crate's website animating a USB stick being written: checking the stick, copying 5,685 tracks, writing export.pdb with 124 playlists, beat grids and waveforms, then checking what was written](/images/crate-usb-write.gif)

## Overview

- **Research before code**: a go/no-go on whether this was sensible at all.
- **Hand-written binary**: `export.pdb` and the analysis files are built with Python's `struct`.
- **Pinned to the real thing**: tests compare pages byte for byte with an export rekordbox wrote.
- **A second reader**: every export is parsed back by separate code before it's written.
- **Never my real sticks**: everything was proven on a disk image first.

## Research before code

Before writing anything, Claude ran a research pass on whether this was a good idea: what the format looks like, which players read what, and where it could go wrong. The answer was "go, with caveats". Then the build was split across parallel agents in separate git worktrees (the database, the audio, the analysis files, and the export that ties them together), followed by an independent review.

The whole writer landed in one evening. The review found eight problems, and the worst was a good one to catch early: if the drive holding my music wasn't plugged in, a write would have treated every track as deleted and taken them off the stick. Now a track whose source can't be read keeps its copy on the stick, and any write that would remove more than a tenth of the tracks has to be confirmed.

## What's on the stick

```text
PIONEER/rekordbox/export.pdb        the library: tracks, playlists, keys
PIONEER/USBANLZ/P021/0000ED0B/      one folder per track
    ANLZ0000.DAT                    beat grid, overview waveforms
    ANLZ0000.EXT                    detailed waveform
Contents/<Artist>/<Album>/...       the audio
```

Even the folder names are part of the format. Each track's analysis folder comes from a hash of its path, so the player knows where to look:

```python
def anlz_slot(file_path: str) -> int:
    encoded = file_path.encode("utf-16-le")
    units = struct.unpack(f"<{len(encoded) // 2}H", encoded)
    return reduce(lambda total, unit: ((total * 0x5BC9 + unit) * 0x93B5 + unit) & 0xFFFFFFFF, units, 0) % HASH_SLOTS
```

## A database made of pages

`export.pdb` is a small database split into 4 KB pages, with tables for tracks, artists, albums, keys, colours, the playlist tree and a few the player uses to draw its menus. Each page packs rows in from the front and keeps a list of where they start at the back.

Text is the fiddly part. There are three ways to store a string, depending on its length and whether it's plain ASCII, and getting it wrong is a quiet way to get garbled names on the deck:

```python
def string(text: str) -> bytes:
    if not text.isascii():
        return long_string(LONG_UTF16, text.encode("utf-16-le"))
    return short_string(text) if len(text) <= SHORT_LIMIT else long_string(LONG_ASCII, text.encode("ascii"))
```

A lot of the file is constants that are hard to explain, like the browse menus and sort orders. Rather than guess, the tests hold fingerprints of eleven pages from an empty export rekordbox wrote itself, and Crate's must match them byte for byte.

## Beat grids and waveforms

The analysis files are made of tagged sections. The beat grid is eight bytes per beat: where it falls in the bar, the tempo in hundredths of a BPM, and the time in milliseconds.

```python
def grid_section(beats: Sequence[Beat]) -> bytes:
    body = b"".join(struct.pack(">HHI", beat.number, beat.tempo, beat.time) for beat in beats)
    return section(b"PQTZ", struct.pack(">3I", 0, GRID_MARK, len(beats)), body)
```

The beats come from [beat_this](https://github.com/CPJKU/beat_this), the same model Crate uses to plan its mixes, and the waveforms are drawn from the audio at 150 columns a second. For now Crate writes the blue waveforms every player understands, not the colour ones.

Timing was the subtle bit. An MP3 decoder adds a short delay before the first real sample, and the encoder adds its own, so a grid that's right in the file lands a few milliseconds late on the deck. Crate shifts every beat and waveform column to match.

## Audio the player can trust

Some files play fine but time badly on a CDJ, so Crate decides per file whether it's safe to copy as it is:

```python
checks = (
    (header.vbr, "VBR MP3"),
    (header.samples_per_frame != timeline.PVBR_FRAME_SAMPLES, f"{header.sample_rate / 1000:g} kHz MP3"),
    (header.trailing > 0, "MP3 with stray bytes after its frames"),
)
```

Anything that fails, plus FLAC, AAC and the odder WAV and AIFF variants, is converted with ffmpeg to 16-bit AIFF on the way. The stick gets checked too: only FAT32 or FAT16 work in every player, so anything else is refused with a plain explanation, and Crate won't run while rekordbox is open, because rekordbox rewrites any device library it can see.

## A second reader

Testing a binary format with the code that wrote it proves very little. So the export is built in a staging folder, then parsed by a separate reader that checks every track: the file exists with the exact name, the size matches, and the analysis sections are there with sane values. The tests also corrupt good exports on purpose to make sure that reader notices.

Only after that are the files copied across, with `export.pdb` written last and read back. If anything fails, the message is the one I care about: *export.pdb and the analysis files were left as they were*. Updates are incremental, so adding ten tracks writes ten tracks.

## Never my real sticks

All of this was proven against a FAT32 disk image made with `hdiutil`, never one of my sticks: check, write, a refused write, switching formats and back, each time read back with the verifier. A stick that already holds a library Crate didn't write is refused outright.

Later I asked for one more safety net: back the stick up before writing. Crate now copies the stick's library and its own record of what it wrote to the Mac before replacing anything, and keeps the last ten.

The code is [on GitHub](https://github.com/m7kvqbe1/crate). When you can't fully explain a format, pin it to a file the real tool wrote, read every write back with code that didn't write it, and practise on something you don't mind breaking.
