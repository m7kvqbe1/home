+++
title = 'An Agent Loop for Long-Running Jobs'
date = 2026-12-14T09:00:00+00:00
draft = false
+++

Most of my agent work is a short loop: ask for a change, review the diff. This was different. I had a job that would take days to finish, running against a source I don't control, and I left [Claude Code](https://www.anthropic.com/claude-code) watching it the whole time. Every couple of hours it read the logs, checked what the job had produced, and fixed the software underneath it while it kept running.

The job is a reconciliation job. There's a wanted list of about a thousand items, each one somewhere among folders offered by hundreds of remote peers. The peers are slow and flaky, and the folders are named however their owners felt like. For each item it searches, decides which folder really is that item, fetches it, and retries with backoff for days if nothing turns up.

Two days in it had 107 commits and 348 tests, and most of that came from the agent reacting to what the job ran into rather than anything I specified.

## Overview

- **A standing loop prompt**: the same supervision prompt on a timer.
- **The job finds the bugs**: real traffic turns up cases no spec would.
- **Red-green under load**: each fix starts as a failing test from the real case.
- **Diff every verdict**: rule changes are replayed over every past decision first.
- **Reversible operations only**: move aside, never delete.
- **Judgement stays with me**: the agent asks about policy and remembers the answer.

## The loop

It's one prompt on a timer, using `/loop`:

```text
/loop 30m Check the job per .claude/skills/<job>/SKILL.md: confirm the
service is running, audit every finished item against the current matcher
and look at the actual files for wrong matches, check the logs for new
errors, triage given-up items. Fix real bugs red-green, restart the service
after code changes, push. Report briefly, and flag anything that needs me.
```

The job runs as a launchd service with SQLite state and a `status --json` command meant for an agent to read, so nothing needs scraping. The repo also has a skill file with the details (where the logs are, which commands are safe, what's worth interrupting me for), which keeps the prompt short.

```mermaid
flowchart LR
    A["Job runs"] --> B["Loop fires"]
    B --> C["Status, logs,<br/>outputs"]
    C -- "fine" --> R["Short report"]
    C -- "bug" --> D["Failing test"]
    D --> E["Fix, commit,<br/>restart"]
    E --> A
```

I ran it every 30 minutes while the code was changing a lot, then every two hours.

## The job finds the bugs

None of these were things I'd have thought to test for:

- **A short title matched a stranger.** An item called `#4` by `Example` matched a folder called `Example 4 Real`, which is something else entirely. The agent spotted it by listing the files it had fetched.
- **Stray copies of finished files.** Nineteen loose files turned up in the root of the output folder. The agent checked each one against its tracked copy, then traced the cause to the networking library: re-queueing a finished transfer resets its save path to a default. The fix points that default somewhere harmless.
- **An unrotated log.** The launchd stderr log had reached 4.6 MB of errors that were already in the rotated main log.
- **A starved queue.** Lower-priority work was scheduled correctly but never ran, because higher-priority work kept arriving ahead of it.

All of these came from looking at outputs (files on disk, logs, queue sizes), not from reading code. That's why "look at the actual files" is in the prompt.

## Red-green under load

Each fix starts with the real case as a failing test, usually one more row in a table of real folder names:

```python
("Example - #4", "@@x\\Shared\\[2014] Example - #4", True),
("Example - #4", "@@x\\Shared\\Someone Else\\Example 4 Real", False),
```

Commits only happen if the whole suite passes. Then the service restarts and carries on with the new rule. Stored candidates are re-checked just before they're fetched, so a rule tightened at lunchtime applies to folders found that morning.

## Diff every verdict

A matching rule that's wrong once is usually right hundreds of times, so tightening it can easily cost more than it fixes. Before any matcher change, the agent replays every stored decision with and without it:

```bash
git stash && uv run python verdicts.py > before.txt
git stash pop && uv run python verdicts.py > after.txt
diff before.txt after.txt | grep '^[<>]'
```

It only commits if the wrong cases are the only ones that flip. This caught the agent more than once. Its first fix for `#4` also rejected two genuine matches, and an earlier rule would have broken 61. Both had green tests.

## Reversible operations only

The agent never deletes anything in the output folder. Wrong matches go to a sibling `-removed` folder, the database is backed up before any edit, and the service is stopped first. That's what let me leave it to act without asking.

## Judgement stays with me

Some questions aren't bugs. A few items only existed below the quality floor I'd set, so the agent asked whether to take them anyway. I said no, and it saved that to memory along with a couple of other decisions, so later checks didn't ask again.

It wasn't flawless. At one point it told me sixteen items were partial copies when the real number was seven, though it caught that itself before acting on it.

## Wrapping up

Normally I ask an agent for a change. Here the job produced the evidence, the agent turned it into tests and fixes, and I checked in every few hours to answer the odd question. If it runs longer than an afternoon, I'd set it up this way again.
