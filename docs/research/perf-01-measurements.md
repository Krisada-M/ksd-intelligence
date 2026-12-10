# PERF-01 — reproducible benchmark and compiler validation

Status: **Rounds 1–2 VERIFIED on Linux for four corpora.** No product code changed (`src/`, `compiler/`, `tests/` untouched). One host, one run: these are measurements of one machine on one day, not a baseline for other hardware. macOS and a repository the size of oh-my-pi are NOT VERIFIED.

## What was run

```sh
node evals/perf/run.mjs --corpora engine,work-sure,corpus-b,forms --runs 5 \
  --source work-sure=<path> --source corpus-b=<path> --out docs/research/perf-01
```

| Item | Value |
|---|---|
| Engine | `fada2d8` on `perf-01-benchmark`, `dirty=false`; `dist/` = `origin/main` `54fcfea`, engine 1.1.0 |
| Compilers | stock TypeScript 5.9.3, sha256 `3ae902c92cc4…`; analysis compiler `typescript-5.9.3-ksd.1.cjs`, sha256 `2cd57993b376…`; `ei setup --check` ready |
| Runtime | private `HOME`, provisioned offline by `evals/perf/env.mjs`; the user's own runtime is not used or changed |
| Host | Linux 6.18.58.1-microsoft-standard-WSL2 x64, AMD Ryzen 7 8700F, 12 logical CPUs, 15.6 GiB, Node v24.21.0 |
| Started / finished | 2026-12-10 05:49:05 UTC → 07:39:12 UTC (1 h 50 min) |
| Design | 5 runs per case and compiler, the two compilers alternating within each run and swapping who goes first; each compiler has its own corpus copy with a fixed config; a new process per CLI command; wall and peak RSS from GNU `time` |
| Host load | 1-minute load 1.6–3.0 during the run (not an idle machine). Stock and patched runs alternate, so the comparison holds; absolute numbers are not an idle-host baseline |

Raw evidence in `docs/research/perf-01/`: `<corpus>-runs.json` (every record), `<corpus>-oracles.json`, `<corpus>-profiles.json`, `<corpus>-summary.json` (one per corpus) and `summary.json` (all four).

## Corpora

| Corpus | What it is | Commit | Scanned / indexable |
|---|---|---|---|
| engine | this repository | `fada2d8` | 618 / 140 |
| work-sure | a mostly non-TypeScript repository | `9e419e7` | 8,434 / 5 |
| corpus-b | a second real TypeScript repository (alias; no source recorded) | `402a798` | 317 / 113 |
| forms | `tests/fixtures/resolve-perf/generate.mjs`: the React Native forms workload of #47 | generated, 3,494 files | 3,494 / 2,928 |

Edit target: a top-level declaration in a non-global TypeScript file (engine `src/core/kernel/config.ts#defaultConfig`, corpus-b `cli/src/lib/config.ts#loadConfig`, forms `src/model0.ts#model0`, work-sure `desktop/src/main.ts#$`).

## Correctness (the stop/go question)

**VERIFIED, 8 oracle sets, all clean:**

| Corpus | `doctor --deep` differences (active vs cold) | Stock differential: references covered | Misses | Adversarial templates equal |
|---|---|---|---|---|
| engine | 0 (patched), 0 (stock) | 1,839 / 1,839 both | 0, 0 | yes, yes |
| work-sure | 0, 0 | 96 / 96 both | 0, 0 | yes, yes |
| corpus-b | 0, 0 | 775 / 775 both | 0, 0 | yes, yes |
| forms | 0, 0 | 3,226 / 3,226 both | 0, 0 | yes, yes |

- 320 measured runs (4 corpora × 8 cases × 5 runs × 2 compilers): 0 failed, 0 index problems reported.
- Incremental == cold holds under both compilers on all four corpora (0 canonical and 0 counter differences).
- The stock compiler finds no reference the index lacks: 5,936 references per compiler, all covered by an edge.
- The analysis compiler keeps the stock union members on the adversarial template patterns (46 = 46).
- The patched and the stock run resolve the same number of files in every case.

This closes, for these four corpora, the item #47 left NOT VERIFIED: `ei doctor --deep --differential 300` with the stock oracle. It does not close it for the owner's large repository.

## Timings

Median wall time in seconds over 5 runs; peak RSS is the median in MiB. "Files" is what an update re-resolved.

| Corpus | Case | Patched | Stock | Files | Peak RSS patched / stock |
|---|---|---|---|---|---|
| engine | cold | 5.53 [5.32..6.10] | 5.44 [5.12..5.59] | 140 | 511 / 519 |
| engine | no drift (`ei impact`) | 0.12 | 0.11 | — | 74 / 74 |
| engine | body | 1.85 | 1.77 | 1 | 377 / 386 |
| engine | signature | 5.31 [5.04..5.83] | 5.25 [5.17..5.57] | 140 | 554 / 564 |
| engine | add | 5.47 | 5.59 | 141 | 552 / 563 |
| engine | delete | 5.49 | 5.59 | 139 | 568 / 572 |
| engine | rename | 5.55 | 5.73 | 140 | 557 / 565 |
| engine | config | 5.69 | 5.75 | 140 (cold) | 511 / 521 |
| corpus-b | cold | 2.55 | 2.63 | 113 | 390 / 400 |
| corpus-b | signature | 1.66 | 1.64 | 7 | 339 / 344 |
| corpus-b | delete | 1.81 | 1.75 | 9 | 361 / 353 |
| work-sure | cold | 2.50 | 2.48 | 5 | 246 / 247 |
| work-sure | signature | 2.61 | 2.46 | 1 | 243 / 245 |
| forms | cold | 5.23 [5.14..5.36] | 58.62 [50.50..64.36] | 2,928 | 374 / 384 |
| forms | no drift | 0.14 | 0.14 | — | 79 / 79 |
| forms | body | 2.45 | 53.45 [42.59..62.24] | 1 | 363 / 370 |
| forms | signature | 2.43 | 51.02 [47.83..61.70] | 2 | 361 / 369 |
| forms | add | 5.02 | 58.13 [55.53..61.85] | 1,556 | 374 / 383 |
| forms | delete | 6.97 [5.29..7.12] | 94.04 [65.21..101.07] | 1,554 | 432 / 380 |
| forms | rename | 6.56 | 89.43 [81.27..95.55] | 1,555 | 373 / 381 |
| forms | config | 6.63 | 89.03 [56.96..99.32] | 2,928 (cold) | 375 / 381 |

The complete table, with min, max, p95, phase times and re-resolved counts per case, is in each `<corpus>-summary.json` and in `summary.json`.

## Reading

1. **The analysis compiler is a large win on the forms workload and costs nothing elsewhere.** On forms, patched is 11.2× faster on a cold build (58.6 s → 5.2 s) and 11.6–21.8× faster on every update. On the other three corpora the two compilers are within 0.18 s of each other in every case, in both directions (largest: engine rename, patched 0.18 s faster). The ranges on forms are wide for stock (50.5–64.4 s cold) and narrow for patched (5.14–5.36 s).
2. **Peak memory is the same for both compilers.** 30 of 32 case pairs differ by under 15 MiB. Two differ more: on forms delete patched peaks 52 MiB higher (432 MiB, range 369–436, against 380 MiB), and on corpus-b body patched peaks 34 MiB lower. The largest value is engine at 572 MiB, far under the 7,997 MB limit.
3. **A one-file edit costs as much as a cold build on this repository.** Adding one export to `src/core/kernel/config.ts` (31 files import it) re-resolves all 140 files in 5.3 s; a cold build is 5.5 s. The same holds for add, delete and rename. Only a body-only edit stays cheap (1 file, 1.8 s). This is the largest daily-use cost on this repository and it is independent of the compiler.
4. **Cause: two separate rules in `Indexer.update()` (`src/core/indexing/indexer.ts`). Measured afterwards in-process, one run each, nothing in `src/` changed.**
   - **engine (signature edit, removed export): the shared-member-name round.** Each resolved file adds the names of its literal members typed by a declaration-less root (`Resolver.sharedMemberNames`, `resolve.ts:356`), and every unresolved file mentioning one is queued (`indexer.ts:923-931`). On engine those names are `ts`, `json`, `low`, `high`, `files`, … from six unrelated files that the round re-resolves anyway. With the hook returning no names, a signature edit resolves 69 files instead of 140 (4.6 s → 2.6 s); with names kept only for files whose surface changed, 69 files (2.9 s). In both runs the update equalled a cold build (`canonicalLines`). Removing the rule outright fails the `54fcfea` soundness case (`update-soundness.test.ts` e: the `a.ts#read → c.ts#BASE.beta` edge is lost); the surface-changed variant keeps it. That is two fixtures, not a proof.
   - **forms (add, delete, rename): the new-or-removed-file rule.** A file added or deleted queues every file with an import edge into the same directory (`filesImportingPrefix`, `indexer.ts:823-830`). The generated fixture keeps all files in `src/`, so 1,555 files qualify, which gives the 1,556 re-resolved files. Turning the shared-name rule off changes nothing here (1,556 files in both runs).
   PERF-05 (dependency-aware invalidation) owns both; PERF-03 owns the name scan.
5. **work-sure is a scan-bound corpus.** 8,434 scanned files, 5 indexable. Its 2.5 s cold build is 1.6 s of scan (profile below); the compiler is 0.7 s. Its edits resolve 1–4 files, correctly: `desktop/src/main.ts` has no importer.
6. **Warm queries are far inside the target.** `ei impact` on an unchanged tree is 0.11–0.14 s including process start (DESIGN §14 target: warm p95 ≤ 300 ms).

## Profiles (separate runs, never inside a timing run)

The build runs in an engine child that the host retires with SIGKILL, so `--cpu-prof` on the CLI profiled an idle parent. `evals/perf/profile-index.mjs` runs the same `Indexer` on the same compiler in the profiled process. Self time by bucket, cold build:

| Corpus | Wall | compiler | engine (`src/core`) | node | native | store |
|---|---|---|---|---|---|---|
| engine | 6.61 s | 4.526 s | 0.758 s | 0.233 s | 0.423 s | 0.184 s |
| forms | 5.62 s | 2.085 s | 1.935 s | 0.345 s | 0.808 s | 0.311 s |
| corpus-b | 2.91 s | 1.869 s | 0.232 s | 0.239 s | 0.282 s | 0.059 s |
| work-sure | 2.85 s | 0.675 s | 0.184 s | 0.402 s | 1.408 s | 0.052 s |

- **engine, corpus-b: the resolve phase is the TypeScript compiler.** On engine the compiler is 74 % of the profiled time of a cold build (`forEachChildRecursively` at the top), and the resolve phase is 69 % of the wall. PERF-02 cannot fix this by removing copies; it has to ask the compiler less.
- **forms: our own code is as large as the compiler.** Of the profiled time, `compiler` is 38 % and `engine` (`src/core`) 35 % (2.09 s against 1.94 s). The resolve phase is 70 % of the 5.6 s wall. This is where removing redundant engine work would show first. PERF-02 starts here.
- **work-sure: the scan is the cost.** 1.6 s of a 2.9 s wall, native time in directory walks and hashing.
- Buckets are a heuristic by file name of the frame URL. The raw per-function lists are in `<corpus>-profiles.json`.

## Oracle gaps (what nothing here checks)

- The differential only covers references that the stock TypeScript reports; a reference TypeScript does not report is not checked.
- It samples 300 declarations per corpus; it is not exhaustive.
- `doctor --deep` compares an incremental index with a cold one under the same compiler. The patched and the stock index are each compared against their own cold rebuild, never with each other; that comparison was made for #47 on the forms fixture and is not repeated here.
- One host, one OS, one Node version. macOS, Bun and a repository the size of oh-my-pi (about 6,800 files) are NOT VERIFIED.
- Timings were taken with a 1-minute load of 1.6–3.0 on the host.

## Next for the owner

- Large repository and macOS, on the owner's machine:

```sh
node evals/perf/run.mjs --corpora forms --runs 5 --out docs/research/perf-01-large
node evals/perf/run.mjs --corpora corpus-b --runs 5 --source corpus-b=<path to the large repository> --out docs/research/perf-01-large
```

- On this machine, `ei setup` is still needed: the runtime under the real home predates #47 (`setup --check`: analysis compiler missing).
