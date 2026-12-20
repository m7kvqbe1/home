+++
title = 'Writing a Pioneer USB Stick Without rekordbox'
date = 2027-01-07T09:00:00+00:00
draft = false
+++

Copy a folder of MP3s onto a USB stick and a Pioneer player will play them, but that's about all it'll do. The playlists, the BPM on load, the scrolling waveform and sync all come from extra files that rekordbox writes when it exports to a stick.

[Crate](https://m7kvqbe1.github.io/crate/), the app from the [last post](/posts/sorting-a-record-collection-by-sound/), writes those sticks without rekordbox. This post covers what's in the export, how the files are laid out, and how Crate uses [baken](https://github.com/M-Igashi/baken) to produce them.

![Crate's USB tab, ready to write 5,726 tracks in 131 playlists to a FAT32 stick, with counts of what it will copy, convert, leave as it is and remove](/images/crate-usb-tab.png)

## Overview

- **The stick**: FAT32 on an MBR partition table, or older players won't see it.
- **`export.pdb`**: a small paged database holding the tracks, playlists and menus.
- **Analysis files**: the beat grid, waveforms and cues, in a few files per track.
- **baken**: turns a rekordbox XML file into all of the above.
- **What the XML needs**: beat grids in the player's timeline, and text the deck's font can draw.

None of this is officially documented. Most of what's publicly known comes from Deep Symmetry's [analysis of the export format](https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/exports.html), which is the place to go for the full detail. The bytes below are from a two-track stick I exported with baken.

## The stick itself

My XDJ-700 reads FAT32 but not exFAT, which is what most big drives come formatted as. The partition table has to be MBR rather than GPT, and older players only look at the first partition, so the music has to be on that one.

The export then looks like this:

```text
PIONEER/rekordbox/export.pdb        tracks, playlists, keys, menus
PIONEER/USBANLZ/P007/0002C945/      one folder per track
    ANLZ0000.DAT                    beat grid, overview waveform, cues
    ANLZ0000.EXT                    scrolling and colour waveforms
    ANLZ0000.2EX                    3-band waveforms
Contents/<Artist>/<Album>/...       the audio
```

This is what Pioneer calls the Device Library, and it's what the CDJ-3000 and everything older reads. The newest players, like the CDJ-3000X and XDJ-AZ, want a different database called OneLibrary instead.

## export.pdb

`export.pdb` is a database split into 4 KB pages, with every number little-endian. The first page is a header: the page size, the number of tables (20), and for each table where its pages start and end. A table's pages form a linked list, each one holding the number of the next.

```mermaid
flowchart LR
    H["Header<br/>20 table pointers"] --> I["Index page"]
    I --> A["Data page"]
    A --> B["Data page"]
```

There are tables for tracks, artists, albums, genres, keys, colours, the playlist tree and the playlist entries. A few more describe the player's own menus, so even the list of things you can browse and sort by is stored on the stick.

Inside a data page, rows fill up from the front, after a 40-byte header. The index to them grows backwards from the end of the page, in groups of 16: an offset for each row, plus a bitmask saying which rows are still there. Deleting a row only needs its bit clearing.

A track row is a block of fixed fields followed by the offsets of 21 strings. Artist, album, genre and key are IDs pointing at other tables. The tempo is in hundredths of a BPM, so 120 BPM is stored as 12000:

```text
e0 2e 00 00
```

### Strings

Strings are easy to get wrong, because they're stored differently depending on what's in them. Short ASCII strings get a one-byte header with the length packed into it. Anything with a non-ASCII character becomes UTF-16 with a four-byte header:

```text
Night Bus   15 4e 69 67 68 74 20 42 75 73
Café        90 0c 00 00 43 00 61 00 66 00 e9 00
```

`0x15` is the length including the header (10), shifted left one bit with the lowest bit set. That low bit is how a reader tells the two apart. `0x90` means UTF-16, followed by the total length. There's a third kind, `0x40`, for ASCII that's too long for the one-byte header.

## The analysis files

Each track has its own folder under `USBANLZ`, named using a hash of the audio file's path on the stick:

```python
def mix(total: int, unit: int) -> int:
    return ((total * 0x5BC9 + unit) * 0x93B5 + unit) & 0xFFFFFFFF


def anlz_slot(file_path: str) -> int:
    encoded = file_path.encode("utf-16-le")
    units = struct.unpack(f"<{len(encoded) // 2}H", encoded)
    total = reduce(mix, units, 0)
    return total % 200003
```

That gives the `0002C945`, and the `P007` is seven of its bits picked out and packed together. The track's row in `export.pdb` stores the full path to its `.DAT` file too, so the two have to agree.

Unlike the database, these files are big-endian. Each one starts with `PMAI` and is then a series of sections, each with a four-letter tag and its length, so a reader can skip any it doesn't recognise:

| Tag | What it holds |
| --- | --- |
| `PPTH` | the path of the audio file |
| `PVBR` | a seek index, for variable bitrate files |
| `PQTZ` | the beat grid |
| `PWAV`, `PWV2` | small overview waveforms |
| `PWV3` | the blue scrolling waveform |
| `PWV4`, `PWV5` | the colour overview and scrolling waveforms |
| `PWV6`, `PWV7` | the 3-band overview and scrolling waveforms |
| `PCOB`, `PCO2` | cue points and loops |

The split across three files follows the hardware. My XDJ-700 only draws the blue waveform, the NXS2 players added colour, and the CDJ-3000 added 3-band.

The scrolling waveforms have 150 columns for every second of audio. In the blue one, each column is a single byte: five bits for the height and three for how white it is.

### The beat grid

The grid has eight bytes for every beat in the track: its position in the bar, the tempo in hundredths of a BPM, and the time in milliseconds. Here are the first four beats at 120 BPM:

```text
00 01 2e e0 00 00 00 00    beat 1, 120.00 BPM, 0 ms
00 02 2e e0 00 00 01 f4    beat 2, 120.00 BPM, 500 ms
00 03 2e e0 00 00 03 e8    beat 3, 120.00 BPM, 1000 ms
00 04 2e e0 00 00 05 dc    beat 4, 120.00 BPM, 1500 ms
```

The grid matters more than I expected. The tempo is already in the track's database row, but without a grid the deck doesn't show a BPM until it has worked one out for itself while playing, and sync and quantise can't use the track at all.

## Writing it with baken

Crate had its own writer for all this at first, but [baken](https://github.com/M-Igashi/baken) does the job better. It's an open source command line tool, it's checked byte for byte against real rekordbox exports, and people have played its sticks on several Pioneer decks. Its input is the XML file rekordbox uses for importing and exporting collections, which Crate could already write.

A track in that XML looks like this:

```xml
<TRACK TrackID="1" Name="Night Bus" Artist="Example Artist"
       Album="Example EP" AverageBpm="120.00" Tonality="8A"
       TotalTime="30"
       Location="file://localhost/Users/me/Music/Night%20Bus.aiff">
  <TEMPO Inizio="0.000" Bpm="120.00" Metro="4/4" Battito="1"/>
</TRACK>
```

Playlists are nested `NODE` elements that refer to tracks by `TrackID`. Writing the stick is then one command:

```bash
baken expressport library.xml --device /Volumes/MYSTICK \
  --no-settings --generate-analysis
```

baken normally copies the waveforms from rekordbox's own analysis. `--generate-analysis` works them out from the audio instead, for tracks rekordbox has never seen, and `--no-settings` leaves the player's own settings alone. There's also `--dry-run` to see what it would do, `--prune` to remove tracks that are no longer in the XML, and `--onelibrary` for the newest players.

It only converts to MP3, so Crate turns FLAC and ALAC into AIFF first, as many players can't play either.

### Reusing the analysis

Working out waveforms means decoding every track, at about two a second. For my 5,726 tracks that's around 45 minutes, every time.

baken will copy an existing analysis if it's given one with `--anlz-dir`, and the stick already has one for every track from the last write. So Crate copies those files off the stick, changes the `PPTH` section to the path of the original file, and hands them back. Only new or changed tracks get analysed, and a rewrite takes seconds.

## Getting the grid right

baken can generate waveforms but not beat grids. Those have to come from the XML, and a track with no `TEMPO` element gets an empty grid.

One `TEMPO` element is enough for a perfectly steady track: a start time in seconds (`Inizio`), a BPM and a beat of the bar (`Battito`). baken fills in every beat from there. Real tracks drift a little, so Crate writes a new one every 16 beats to pull the grid back into line.

The times also have to be in the player's timeline. MP3 encoders add a short silence to the start of a file, which many decoders trim off and Pioneer players don't. baken's docs put it at 51 ms for the MP3s it makes. Find the beats with a decoder that trims and the whole grid lands early by that much, which is plenty to hear in a mix. Crate reads the MP3's header to work out the gap and adds it to every marker.

## What the font can't draw

The database will hold any character, but the deck still has to draw it. My tempo playlists had names like `120–123 BPM`, with an en dash, and the XDJ-700 showed something like a Chinese character in the middle.

The bytes on the stick were right: `13 20`, an en dash in UTF-16. The player's font just doesn't have one. So Crate swaps typographic punctuation for the plain version in track titles and playlist names:

```python
def deck_text(text: str) -> str:
    return unicodedata.normalize("NFC", text).translate(DECK_TEXT)
```

`DECK_TEXT` maps dashes to `-`, curly quotes to straight ones and `…` to three dots.

## Checking a stick

Some things worth knowing if you're writing one yourself:

- **Read it back with different code.** A bug in how you think the format works will be in both halves if the reader shares code with the writer.
- **Use a disk image first.** `hdiutil` on a Mac can make a FAT32 one, which catches filename and partition problems without risking a real stick.
- **Don't check it in rekordbox.** It can rewrite the library on any stick it opens, so you're no longer looking at what you wrote. Use a player.

## Wrapping up

The format looks odd in places, but there isn't much to it: a small database, some tagged files and a folder of audio. If you just want a stick that works, use [baken](https://github.com/M-Igashi/baken). If you want to see how Crate feeds it, the code is [on GitHub](https://github.com/m7kvqbe1/crate).
