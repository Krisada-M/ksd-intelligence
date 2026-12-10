# PERF-01 handoff

Branch `perf-01-benchmark` (worktree `../ksd-perf01`), from `perf-plan` `06f897f`. Nothing pushed.

## Done

- Round 1: harness (`evals/perf/bench.mjs`, `run.mjs`, `profile-index.mjs`, `bench.test.mjs`). Disposable corpus copies, one per compiler; eight CLI cases; alternating compilers; oracles; in-process CPU profiles; `--resume` after a cut-off run; one summary per corpus.
- Round 2: one run of all four corpora, 5 runs per case and compiler. Report: `docs/research/perf-01-measurements.md`. Raw evidence: `docs/research/perf-01/`.
- Gates: `node --test evals/perf/*.test.mjs` passes; eslint and prettier clean on `evals/perf`.

## Results in one line each

- All 8 oracle sets clean: incremental == cold, 0 differential misses in 5,936 references per compiler, templates equal. 320 runs, 0 failed.
- Forms (3,494 files): patched cold 5.2 s against stock 58.6 s (11.2×); updates 11.6–21.8× faster.
- Engine, corpus-b, work-sure: the two compilers are within 0.18 s of each other in every case, in both directions.
- On this repository a one-file edit re-resolves all 140 files and costs as much as a cold build (5.3 s against 5.5 s). Two rules cause the fan-out (measurements report, point 4). On engine it is the shared-member-name round: limiting it to files whose surface changed halves the work (140 → 69 files) and still equals a cold build on engine and on the `54fcfea` soundness case. On forms it is the added-or-removed-file rule (1,555 files import from `src/`).

## In progress

None.

## Next command

On the owner's machine, with the large repository:

```sh
node evals/perf/run.mjs --corpora corpus-b --runs 5 --source corpus-b=<path> --out docs/research/perf-01-large
```

## Open questions

1. Stop/go on PERF-01 as the basis for PERF-02 and PERF-03: are the four corpora enough, or is the large repository required first?
2. PERF-02's target: on forms, engine code is 35 % of the profiled time of a cold build (as large as the compiler); on engine, the compiler is 74 %. Which one first?
3. PERF-03 / PERF-05: the whole-repository fan-out after one edit is the largest daily-use cost here. Should it move ahead of PERF-02?
4. Should the benchmark become a release gate (a short run in CI), or stay an on-demand tool?
5. Round 3, the review by a different vendor, has not started. This lane was written by one model family only.
