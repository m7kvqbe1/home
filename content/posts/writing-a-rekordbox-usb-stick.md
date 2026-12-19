+++
title = 'Writing a Pioneer USB Stick Without rekordbox'
date = 2026-12-19T10:00:00+00:00
draft = true
+++

In the [last post](/posts/sorting-a-record-collection-by-sound/) [Crate](https://m7kvqbe1.github.io/crate/) sorted my library into crates. That's only useful if the crates end up somewhere I can play them, and for me that means a USB stick in my XDJ-700.

This started before Crate existed. I'd asked [Claude Code](https://www.anthropic.com/claude-code) to get a folder of tracks onto a drive for the decks. The first thing it found was that the XDJ-700 can't read exFAT, so the drive needed a FAT32 partition, placed first because older players only look at the first one. The second thing was less fixable: a plain folder of MP3s isn't really what a Pioneer player wants. It wants a rekordbox export, with a database for browsing and per-track files for the beat grid and waveform. Normally only rekordbox writes those.

When we turned Crate into a Mac app, one of the questions was whether to stop at exporting a rekordbox XML file or to write the stick directly. I said write it. This post is how that went: the writer we built, the afternoon we spent blaming it for something it hadn't done, and why a different tool writes the stick now.

![Crate's website animating a USB stick being written: checking the stick, copying the tracks, writing export.pdb with the playlists, beat grids and waveforms, then checking what was written](/images/crate-usb-write.gif)

## Overview

- **A database made of pages**: Crate's first writer built `export.pdb` and the analysis files with Python's `struct`.
- **A second reader**: every export was parsed back by separate code, and pinned byte for byte to one rekordbox wrote.
- **It wouldn't play**: an afternoon of tests chased a playback bug that was the tempo fader.
- **Handing the stick to baken**: [baken](https://github.com/M-Igashi/baken) writes the stick now, and Crate feeds it.
- **A font with no en dash**: the XDJ-700 can't draw some punctuation, so Crate writes plain characters.

Claude researched the format first, then built the writer with parallel agents in one evening, and an independent review found eight problems. The worst was a good one to catch early: if the drive holding my music wasn't plugged in, a write would have treated every track as deleted and taken it off the stick. Now any write that would remove more than a tenth of the tracks has to be confirmed.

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

A lot of the file is constants that are hard to explain, like the browse menus and sort orders. Rather than guess, the tests held fingerprints of eleven pages from an empty export rekordbox wrote itself, and Crate's had to match them byte for byte.

The analysis files are made of tagged sections. The beat grid is eight bytes per beat: where it falls in the bar, the tempo in hundredths of a BPM, and the time in milliseconds. The beats came from [beat_this](https://github.com/CPJKU/beat_this), the same model Crate uses to plan its mixes, shifted by the few milliseconds an MP3 decoder adds before the first real sample.

## A second reader

Testing a binary format with the code that wrote it proves very little. So the export was built in a staging folder, then parsed by a separate reader that checked every track: the file exists with the exact name, the size matches, and the analysis sections are there with sane values. The tests also corrupted good exports on purpose to make sure that reader noticed.

All of it was proven against a FAT32 disk image made with `hdiutil` before it went near one of my sticks. Then I wrote my real library to the stick, all 5,726 tracks, and took it to the deck.

## It wouldn't play

Every track showed its waveform. Most showed no BPM, and none of them would play or cue. Press play and the playhead sat still in silence.

The missing BPM was a real bug: Crate had only written beat grids for the 44 tracks it had analysed for mixing, and the couple of tracks that showed a BPM were among them. But those wouldn't play either, so the grid wasn't the problem, and we spent the afternoon on playback:

1. **The partition type.** The stick's FAT32 partition was marked 0x0B, the type macOS writes, rather than the 0x0C that's known to work on an XDJ-700. Changing it is one byte in the partition table. Still silence.
2. **A control.** I exported two tracks with rekordbox itself onto the same stick. One of them played, which looked like proof that Crate's export was at fault.
3. **The database.** Claude built test databases with labelled copies of the one track that had played. In a test database of about 900 tracks all nine copies played. Inside a rebuild of my real library, none did.
4. **The analysis files.** Each copy got its own mix of rekordbox's and Crate's analysis files, to see which file broke playback. The results contradicted each other, and then the control failed: a copy set up exactly like one that had played minutes earlier didn't.
5. **rekordbox's own export.** That failed too, even after a power cycle.

At that point I'd had enough of my own exporter and pointed Claude at baken, which can write a stick from a rekordbox XML file. A freshly erased partition, written by baken, didn't play either. Three different writers, the same silence. It was the deck.

It was the tempo fader. With the tempo range on WIDE it goes all the way to -100%, which is a speed of zero, and pulled down that far the track loads and never moves. Most likely every "it played" earlier that afternoon was just the fader being somewhere else, so none of the results could be trusted. A known-good control run first, and a question about the deck's settings, would have saved the afternoon.

## Handing the stick to baken

Crate's writer may well have worked all along. I kept baken anyway. Crate's own writer was about 3,000 lines that had to keep matching rekordbox, while baken is maintained, checked byte for byte against rekordbox exports and already played on several Pioneer decks. Crate already had to write a rekordbox XML file, and that's exactly what baken reads.

So the XML had to carry what the stick needs, and until then it hadn't carried a tempo at all, so a stick written from it would have shown no BPM either. Now every track gets its BPM and key, and every steady track gets a beat grid: one `TEMPO` marker per 16-beat block of kicks, so the grid follows a track that drifts.

```python
def marker(start: float, bpm: float, beat: int) -> ET.Element:
    return ET.Element("TEMPO", Inizio=f"{start:.3f}", Bpm=f"{bpm:.2f}", Metro=f"{BEATS_PER_BAR}/4", Battito=str(beat % BEATS_PER_BAR + 1))
```

Most tracks had never been through the mix analysis, so a new `crate grids` command runs it over the whole library: resumable, in parallel, and about six hours for mine. Of the 5,726 tracks on my stick, 4,145 now have a grid. The rest aren't steady enough for a grid, but they still get their BPM.

Crate still does the parts that are about my library rather than the format:

- **Conversion**: FLAC and ALAC files become AIFF on the way, in batches sized to the Mac's free space. Each is named after a hash of its source path, so a re-converted track replaces its old copy and keeps its history on the deck.
- **Reuse**: baken analyses every track on every write, about two a second, so a full rewrite took 45 minutes. Crate now copies the stick's existing analysis back in for tracks that haven't changed, and the same write takes seconds.
- **Safety**: the confirmation before removing more than a tenth of the tracks carried over, and Crate backs up the stick's library to the Mac before replacing anything, keeping the last ten.
- **Packaging**: the Mac app bundles baken and the LAME MP3 encoder it uses, pinned by checksum, so writing a stick needs nothing else installed.

Then I deleted Crate's own writer: almost 4,900 lines including its tests, in one PR.

## A font with no en dash

The next morning, with the grids on, the first thing I noticed was a character that looked like Chinese between the numbers in every tempo playlist: `120–123 BPM` with something that wasn't a dash in the middle.

The database was right. The name was stored as UTF-16, `13 20` for the en dash, the same bytes rekordbox writes. The XDJ-700's font just doesn't have an en dash, and most likely not curly quotes or an ellipsis either. So Crate now writes plain characters for anything the deck shows:

```python
def deck_text(text: str) -> str:
    return unicodedata.normalize("NFC", text).translate(DECK_TEXT)
```

`DECK_TEXT` maps dashes to `-`, curly quotes to straight ones, `…` to three dots and odd spaces to plain ones, and drops zero-width characters. It covers playlist names and track titles. Artists and albums stay as tagged, because baken builds the stick's folders from them, and changing them would move files that only exist on the stick.

The code is [on GitHub](https://github.com/m7kvqbe1/crate). When you can't fully explain a format, pin it to a file the real tool wrote and read every write back with code that didn't write it. When something stops working, check the hardware against a known-good control before you blame the code. And if someone else maintains a good version of the thing you built, it's worth letting yours go.
