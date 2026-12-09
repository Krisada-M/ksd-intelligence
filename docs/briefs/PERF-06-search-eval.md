# PERF-06 — Search evaluation harness (agent brief, DRAFT)

**Draft.** Written from the code at `54fcfea` on 2026-12-09. Round 1 therefore starts with the reconcile below.

Read `docs/briefs/README.md` (common rules) and `docs/briefs/PERF-README.md`. Then `docs/DESIGN.md` §6.11, `docs/TOOLS.md` §7, `docs/briefs/M6a-search.md`, `docs/research/m6a-measurements.md`, `tests/golden/search-queries.md` (protected and still PROPOSED: read, never edit), `src/core/search/lexical.ts` (read-only), `evals/run.mjs`, `evals/cases.mjs`, `evals/grade.mjs`, `evals/v2c-value.mjs`.

**Branch:** `perf-06-search-eval` from `perf-plan`.

## Goal

One repeatable harness that says with numbers whether a ranking change helped or hurt. It runs before PERF-07 changes any ranking. Baseline only: no ranking change here.

## Round 1 — reconcile, then query sets, metrics, runner

**Reconcile first (change nothing yet):** compare this brief with the code. Report every mismatch with `file:line` on both sides in the round report. Where the brief and `AGENTS.md` agree, continue; where they conflict, stop and report.

New files in `evals/`; nothing under `src/`.

- **Labeled query sets** (`evals/search-eval-cases.mjs`). Labels: `exact` (the query is a declaration name), `behavioral` (words for what the code does, no symbol name), `ambiguous` (several plausible targets), `cross-package` (the target is in another package), `graph` (the target is a caller, callee or implementer of a named declaration). Each case carries the query, the expected stable keys with a grade, the corpus and `dev` or `holdout`. Build on `tests/golden/search-queries.md` and the "Missing" entries of `docs/dogfood-log.md`; do not copy that file. The holdout split is evaluated, never tuned on.
- **Metrics** (`evals/search-eval.mjs`): candidate recall (is a relevant declaration in the candidate set before ranking), Recall@k, MRR, nDCG, latency (a new process per query, and warm in-process), determinism (repeated runs, and a cold against an incremental index, give the same bytes), per label and per corpus. One raw record per run, through `evals/perf/env.mjs`.
- **Tests** (`evals/search-eval.test.mjs`): each metric on hand-computed values; the determinism check; no absolute path in the evidence.
- Thresholds are PROPOSED in the report. The owner sets them.

## Round 2 — baseline and agent tasks

- Baseline on this repository and on the second real TypeScript repository available on the host (alias, pinned commit): `docs/research/perf-06-baseline.md` with the raw records.
- **Agent tasks:** a fixed set of find-the-code prompts that do not name the symbol, on synthetic fixtures as `evals/cases.mjs` does (no private source is sent to a model). Count success, tokens, file reads, tool calls and wall time from the transcript. Wire it as a sibling of `evals/run.mjs`; the ten existing cases and their grader stay as they are.
- The agent runs need an authorized eval home (`docs/release-checklist.md` §1). None exists on the host where this brief was written. Do not use the caller's own OMP login and do not copy credentials. Run everything up to the model call, prove the wiring on the fixture alone, and write the owner's exact command. The model numbers are NOT VERIFIED.

## Round 3 — review, then fix

Use the round types in `README.md`.

**Review focus**

1. A holdout case used for tuning; a split that leaks.
2. A case that does not match its label.
3. Metric math that differs from the stated definition.
4. A determinism claim the test does not check.
5. Private source or an absolute path in committed evidence.
6. A ranking change under `src/` smuggled into an evaluation task.

## Gates (every round)

`node --test evals/search-eval.test.mjs evals/perf/*.test.mjs`, `npm run lint`, `npm run format:check`. `node --test evals/run.test.mjs` if a file it covers is touched. `npm run check:dist` needs no `dist/` change.

## Do not

- Change `src/**`, `tests/**`, a golden, a snapshot, `evals/run.mjs` or `evals/cases.mjs`.
- Tune on the holdout split.
- Add embeddings, a graph database, a framework bridge or a dependency.
- Use the caller's own OMP login for an agent run, or copy credentials into an eval home.

## Acceptance (from the owner's task)

1. Build labeled exact/behavioral/ambiguous/cross-package/graph query sets across real corpus sizes and held-out cases.
2. Capture candidate recall, Recall@k, MRR/nDCG, latency and determinism.
3. Evaluate actual agent tasks with controlled prompts/models, success, tokens, reads, calls and time.
4. Preserve raw evidence, avoid holdout tuning; owner approves thresholds.
