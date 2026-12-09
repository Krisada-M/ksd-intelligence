# PERF-01 — Reproducible benchmark and compiler validation (agent brief, DRAFT)

**Draft.** Written from the code at `54fcfea` on 2026-12-09. Round 1 therefore starts with the reconcile below.

Read `docs/briefs/README.md` (common rules) and `docs/briefs/PERF-README.md`. Then `docs/DESIGN.md` §6.2.1 and §14, `docs/research/m2a-measurements.md` and the #47 commit message (`git log -1 54fcfea`).

**Branch:** `perf-01-benchmark` from `perf-plan`.

## Goal

A benchmark the owner can rerun on any host and whose numbers can be trusted: pinned inputs, the real CLI, alternating stock and patched compiler, raw evidence. It changes no product code. It ends with the owner's stop/go, because PERF-02 and PERF-03 start from it.

## Round 1 — reconcile, then harness

**Reconcile first (change nothing yet):** compare this brief with the code. Report every mismatch with `file:line` on both sides in the round report. Where the brief and `AGENTS.md` agree, continue; where they conflict, stop and report.

New files under `evals/perf/`; nothing under `src/`.

- **Pinning.** `evals/perf/env.mjs` (shared with PERF-06) provisions the isolated runtime, pins the engine commit, the corpus commits, Node, OS and hardware, and writes evidence. Add compiler identity: the provisioned analysis compiler (file name and verified SHA-256, from `ei status` or `ei setup --check`), the stock compiler (version and SHA-256 of the `typescript` package the corpus resolves) and `impact.useWorkspaceTypescript`.
- **Cases, each through the real CLI** (`node dist/adapters/cli/main.js`, a new process per command): cold build (`index --full`), no drift (`impact` on an unchanged tree), body edit, signature edit, add file, delete file, rename, config change. An edit is applied to a disposable copy of the corpus and reverted before the next case.
- **Alternation.** Stock and patched compiler in alternating order, at least 5 runs each per comparison. Record per run: wall time, phase times, peak RSS, error and work counts (scanned, resolved, re-resolved files); then median and range.
- **Oracles, per corpus and compiler:** `ei doctor --deep` (incremental == cold), `ei doctor --deep --differential <n>` against the stock compiler (no unexplained misses), the adversarial template patterns of `tests/packaging/compiler-reduction.test.js`, and a written list of what no oracle here can check.
- **Profile, separately:** one CPU profile of a cold build and of the signature-edit case per corpus; name the dominant cost of each phase. PERF-02 starts from this.
- One small test, run by `node --test evals/perf/*.test.mjs`, on a generated fixture: the harness runs, writes every field and leaves no absolute path in the evidence.

Code to read before writing: `src/adapters/cli/main.ts` (the `USAGE` block), `src/core/engine/typescript.ts` (`analysisCompilerPath`, `resolveTypescript`), `src/core/indexing/doctor.ts` (the unmodified compiler is the oracle), `src/core/indexing/stamp.ts` (extractor stamp), `compiler/build.mjs`, `compiler/reduce-templates.mjs`, `tests/core/resolve-perf.test.ts`.

## Round 2 — runs and evidence

- Corpora on this host, each a disposable copy at a pinned commit: this repository (about 113 indexable files, dependencies installed); `work-sure` (a mostly non-TypeScript repository); the second real TypeScript repository of about 130 files available on the host (recorded under an alias); the generated form-field fixture (`node tests/fixtures/resolve-perf/generate.mjs`, 2,928 files: the React Native forms workload of #47).
- Not available on this host: a large real repository (oh-my-pi, about 6,800 files) and macOS. Both are NOT VERIFIED here; write the exact commands for the owner.
- `docs/research/perf-01-measurements.md`: environment, a table per corpus and case, oracle results, profile summary, what moved against #47 and M2a, and the stop/go question. Raw records under `docs/research/perf-01/`.

## Round 3 — review, then fix

Use the round types in `README.md`.

**Review focus**

1. A number that is not backed by a raw record.
2. Timing taken on a loaded host, or with profiling in the same run.
3. An oracle run that was skipped, shortened or explained away.
4. An absolute path or private source in committed evidence.
5. Any change under `src/`, `compiler/`, `tests/` or a protected path.

## Gates (every round)

`node --test evals/perf/*.test.mjs`, `npm run lint`, `npm run format:check`. `npm run check:dist` needs no `dist/` change.

## Do not

- Change `src/**`, `compiler/**`, a test under `tests/`, a golden or a snapshot. A compiler or engine defect found here is reported with its evidence and fixed in its own task; it stops this lane.
- Add a dependency.
- Run timing and profiling in the same run.
- Publish an absolute path or the source of a private repository.

## Acceptance (from the owner's task)

1. Pin main SHA, compiler hashes, OS/runtime/hardware and corpus SHAs.
2. Run actual CLI cold/no-drift/body/signature/add/delete/rename/config cases including large repositories and React Native forms.
3. Alternate stock and patched compiler at least five runs per comparison; record wall/phase times, median/range, peak RSS, error/work counts and resolved files.
4. Profile separately.
5. Require canonical incremental/cold and stock/patched equality, stock differential with no unexplained misses, adversarial template patterns and explicit oracle gaps.
6. Publish raw evidence and owner stop/go.
