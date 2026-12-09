# PERF — the performance program (KSD-PERF-01 … 10)

**Status: PROPOSED.** The tasks are the owner's: Aevum project `KSD`, tasks `KSD-PERF-01` … `KSD-PERF-10`, created 2026-12-09 and each marked "PROPOSED, not verified". Their acceptance criteria are copied into the briefs unchanged. This file sets the order, the lanes, the rules every PERF task follows and the one-line prompt. The common rules, round types and contingencies of `docs/briefs/README.md` apply to every round.

```text
Read docs/briefs/README.md, docs/briefs/PERF-README.md and docs/briefs/<brief>.md, then do Round <n>.
```

## Base

`origin/main` `54fcfea` on 2026-12-09: perf fix #47, the historical audit anchor of the task set, one commit after tag `v1.1.0`. Re-pin before each wave; a wave never starts from a stale local `main`.

## Why

DESIGN §14 keeps advisory daily-use baselines (D63): cold ≤ 5 s on this repository or ≤ 30 s on a large daily repository, drift update ≤ 3 s, warm impact p95 ≤ 300 ms. The reference numbers on oh-my-pi are far from them (cold build 145 s, one-file body edit 25 s, signature edit 124 s, peak RSS 7.1 GB). #47 fixed one stall (template-literal unions; the public fixture went from 31.99 s to 4.19 s) and left one item NOT VERIFIED: `ei doctor --deep --differential 300` on the owner's large repository with the stock oracle. PERF-01 closes that first.

## Order

| Wave | Task | Brief | Blocked by | State |
|---|---|---|---|---|
| W1 | PERF-01 Reproducible benchmark and compiler validation | `PERF-01-benchmark.md` | — | in progress |
| W1 | PERF-06 Search evaluation harness | `PERF-06-search-eval.md` | — | in progress |
| W2 | PERF-02 Eliminate redundant computation | to write | 01 | not started |
| W2 | PERF-03 Adaptive candidate discovery | to write | 01 | not started |
| W2 | PERF-07 Intent-aware retrieval and graph ranking | to write | 06 | not started |
| W3 | PERF-04 Demand-driven compiler lifecycle | to write | 02 | not started |
| W4 | PERF-05 Dependency-aware invalidation | to write | 03, 04 | not started |
| W5 | PERF-08 Agent context and token optimization | to write | 05, 07 | not started |
| W5 | PERF-09 Production reliability and fault injection | to write | 05 | not started |
| W6 | PERF-10 Production release qualification | to write | 08, 09 | not started |

The tasks of one wave run in parallel, each in its own branch and worktree. A task without a brief is not started; its brief is written and accepted during the wave before it.

## File ownership

One writer per file per wave. Paths under `src/core/` unless noted; line numbers are at `54fcfea`.

| Task | Owns |
|---|---|
| 01 | new `evals/perf/**` |
| 06 | new `evals/search-eval*.mjs` |
| 02 | `indexing/resolve.ts`, `indexing/keys.ts`, `indexing/declarations.ts`, `indexing/surface.ts`, `storage/records.ts` (`recordWriter` :182) |
| 03 | `indexing/indexer.ts` (`mentionsAnyName` :285-317, call sites :838 and :928), new `indexing/candidates.ts` |
| 07 | `search/lexical.ts` (score :384), `search/segments.ts`, `search/render.ts` |
| 04 | `indexing/indexer.ts` (`createPrograms` :522 and :607, `lighten` :605, `memoryTight` :599), `indexing/program.ts`, `indexing/packages.ts`, `engine/child.ts` |
| 05 | `indexing/indexer.ts` `update()` :740-993, `indexing/surface.ts`, `indexing/differential.ts`, `storage/records.ts` (:314-390), `impact/session.ts` |
| 08 | `impact/render.ts`, `impact/query.ts` (output only), `src/adapters/omp/extension.ts`, `src/adapters/agy/skills.ts`, `src/adapters/cli/main.ts` |
| 09 | `engine/lock.ts`, `engine/host.ts`, `engine/build.ts`, `indexing/verify.ts`, `indexing/indexer.ts` `finish()` :994, `storage/sqlite.ts`, `verify/**` |
| 10 | `docs/release-checklist.md`, `validate-release.js`, `CHANGELOG.md`, `package.json` version, `.github/workflows/**` |

The integration owner alone changes `package.json` scripts, `README.md`, `docs/TOOLS.md`, `docs/DESIGN.md`, `CHANGELOG.md` and `dist/`. A `dist/` conflict is resolved by a rebuild, never by hand.

## Measurement rules (every PERF task)

- Same repository snapshot, runtime and hardware class before a regression or an improvement is claimed.
- `evals/perf/env.mjs` provisions an isolated runtime under a private `HOME` (offline; the real `ei setup` stays owner-run), pins the engine commit, the corpus commits, Node, OS and hardware, summarises samples and writes raw evidence. Every harness uses it; no second way. The engine runs as `HOME=<private home> node dist/adapters/cli/main.js …`.
- A performance claim needs at least 5 alternating stock and patched runs on a real workload: median and range of wall and phase times, peak RSS, error and work counts. Keep a change only for a measured end-to-end gain, and record the rollback.
- A stock-versus-patched comparison neutralises the extractor stamp: any indexing edit changes the stamp and forces a cold update on the first run (DESIGN §6.2.1).
- Profiling is a separate run, never inside a timing run.
- Timing runs are serialized across lanes: `flock -w 7200 /tmp/ksd-perf-host.lock <command>`. Every run record carries the load average.
- Evidence names a corpus by name or alias and commit. No absolute home path, no source text of a private repository.
- Labels as in `AGENTS.md`: VERIFIED, MOCK-ONLY, NOT VERIFIED, PROPOSED.

## Lane rules

`AGENTS.md` allows one milestone at a time unless the owner approves a lane exception; D69 covers V2 and UI polish only. On 2026-12-09 the owner read the wave plan and said to start. That is read as approval of W1, two lanes that change no product code. **PROPOSED for the owner:** record the PERF lane exception as D71 in DESIGN §15 and name PERF in the lane-run paragraph of `AGENTS.md`.

- One branch and one worktree per task, from the base of its wave.
- No push, tag, merge or publish. Commit locally with `dist/` (`npm run check:dist` passes after the commit).
- Protected paths (`scripts/check-protected-paths.mjs`): `tests/golden/**`, `src/policy/**`, `tests/policy/**`, `tests/snapshots/**`. The owner adds the `owner-approved` label; a lane never edits them to get green.
- Product code under `src/**` changes only by the task that owns the file, in its wave. The harness tasks 01 and 06 change nothing under `src/`.
- A wrong `low`, an unexplained oracle miss or a changed golden stops every lane (contingency D in `README.md`).
- A task is done only after its gates, `docs/research/perf-<NN>-handoff.md` (done, in progress, next command, open questions), a report in the `AGENTS.md` template, and a review round by a different-vendor model.
- The Aevum task moves `todo` → `in_progress` → `done` through the integration owner; `done` needs the owner's acceptance of the report.
- macOS evidence and large-repository evidence are owner-side when the host has neither; a lane writes the exact command and marks it NOT VERIFIED.
