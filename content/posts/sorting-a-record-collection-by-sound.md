+++
title = 'Sorting a Record Collection by How It Sounds'
date = 2026-12-18T09:00:00+00:00
draft = false
+++

I have a few thousand tracks and no good way of finding the twenty that belong together. So I asked [Claude Code](https://www.anthropic.com/claude-code) whether it could sort them into playlists "based on things that might go together", and get them into rekordbox without me clicking through the UI. I even suggested it could listen to snippets itself.

It couldn't, but it knew what could. Five days and 320 commits later that question had become [Crate](https://m7kvqbe1.github.io/crate/), a free Mac app that sorts my library into crates and writes them to a USB stick for the decks. This post is about how the sorting works, and which of the decisions were Claude's and which were mine.

![Crate in its text-mode interface: 72 crates grouped by leading style down the left, and the Deep Techno, Tech House crate open on the right with each track's BPM, key, energy and styles](/images/crate-app-crates.png)

## Overview

- **Listen once**: one neural network pass per track, stored in SQLite and reused for everything else.
- **Two opinions on style**: what the model hears, plus what Discogs says the release is.
- **No crate count to pick**: groups split until they hang together, then merge back.
- **The calls stayed mine**: Claude proposed the thresholds; I judged the crates.

## Listen once

The first reply was a plan, not code. The heavy lifting would be done by [Essentia](https://essentia.upf.edu/), an audio analysis library from the Music Technology Group in Barcelona. It handles decoding and the classic signal processing (BPM, key, loudness), and the same group publishes pre-trained models to go with it.

The one that matters is `discogs-effnet`, a network trained to predict a release's Discogs styles from its audio. There was one catch: it's built for TensorFlow, which Essentia doesn't ship on macOS. Before scaffolding anything, Claude found the model was also published as ONNX, ran it on a real track through ONNX Runtime and checked the outputs. Only then did commit one happen, which is the order I'd want from a person too.

Each track gets decoded once, cut into up to 48 short slices, and run through both:

```python
bpm = es.RhythmExtractor2013(method="degara")(audio)[0]
key, scale, strength = es.KeyExtractor(profileType="edma")(audio)
audio16 = es.Resample(inputSampleRate=ANALYSIS_RATE, outputSampleRate=MODEL_RATE, quality=4)(audio)
activations, embeddings = SESSION.run(None, {"melspectrogram": mel_patches(audio16)})
```

The model gives two things, averaged over the slices: 400 style probabilities ("Deep House 0.6, Tech House 0.3…") and a 1,280-number embedding from the layer underneath, which works as a fingerprint of how the track sounds. Both go into SQLite, about 3 KB a track.

That's the only time audio gets decoded. Seven smaller Essentia models for mood and vocals (party, aggressive, relaxed and so on) run later on the *stored* embeddings, so adding one doesn't mean re-listening to the whole library.

```mermaid
flowchart LR
    A["Audio"] --> B["Essentia<br/>BPM, key, loudness"]
    A --> C["discogs-effnet<br/>styles + embedding"]
    B --> D[("SQLite")]
    C --> D
    X["Discogs"] --> D
    D --> E["Cluster"]
    D --> F["Mood models"]
    E --> G["Crates"]
```

## Two opinions on style

The model only knows what it can hear. Discogs knows what a release was *sold as*, which is often closer to how a DJ thinks about a record. Most of my tracks match a release there, so each track's style vector is both, mapped onto the same 400 classes and added together:

```python
heard = normalise_rows(np.array([track.activations for track in tracks]))
return normalise_rows(heard + normalise_rows(tagged))
```

Tracks are grouped on that style vector together with the fingerprint, weighted so neither drowns the other out. Tempo is deliberately left out. Two tracks at 122 and 128 BPM can sit in the same crate; that's what pitch faders are for.

## No crate count to pick

I'd said 20–40 tracks a playlist sounded fine. When Claude reported back, it had quietly dropped that: some groups of records really do belong together in bigger numbers, and some small ones are a mess. So instead of choosing how many crates to make, it keeps splitting groups in two until each one hangs together:

```python
def split(matrix: np.ndarray, members: list[int]) -> list[list[int]]:
    if len(members) < MIN_CLUSTER * 2 or coherence(matrix, members) >= COHERENCE:
        return [members]
    labels = KMeans(n_clusters=2, n_init=4, random_state=0).fit_predict(matrix[members])
    halves = [[member for member, label in zip(members, labels) if label == side] for side in (0, 1)]
    return [group for half in halves if half for group in split(matrix, half)]
```

Think of every track as a point on a map, where tracks that sound alike sit close together. K-means is the standard way of cutting a pile of points into two clumps. A group stops being split once its tracks sit tightly enough around their middle, which is what `coherence` measures.

The first full run put 4,547 tracks into 143 playlists, with a median of 15 tracks each and near-identical groups spread across three or four of them. Technically right, useless in a booth, and I said so. The fix was a merge pass: keep folding the two most alike groups together, as long as the result still hangs together and stays under 150 tracks. That took it to 61. Tiny groups join the nearest crate if they sound close enough, and anything left goes into an honest "Unsorted" playlist rather than being forced in.

My library now sits at 72 crates. I've never typed that number anywhere.

## What it said it hadn't checked

The thing I trusted most wasn't a feature. When I checked in from my phone and asked if it really worked, the reply split into what it had checked (every track analysed, the rekordbox file valid, every path pointing at a real file, tests passing) and what it hadn't: how the review page looked, because the browser wouldn't launch, and the rekordbox import, which it couldn't drive. That told me exactly what to test once I was back at my desk.

Getting all of this onto a USB stick a CDJ will actually read is [the next post](/posts/writing-a-rekordbox-usb-stick/).

The models are [Essentia's](https://essentia.upf.edu/models.html), released under CC BY-NC-SA 4.0, and Crate's code is [on GitHub](https://github.com/m7kvqbe1/crate). The model decides what sounds alike; knowing what's useful to have in a crate is still my job.
