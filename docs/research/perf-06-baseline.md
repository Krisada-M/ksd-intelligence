# PERF-06 — search evaluation baseline

Status: **Rounds 1–2 VERIFIED on Linux.** The owner decides on the thresholds proposed here, and the agent-task model numbers are NOT VERIFIED. There is no ranking change: `src/` is untouched.

## What was run

```sh
node evals/search-eval.mjs --corpus-b-source <path to the second TypeScript repository> --out docs/research/perf-06
```

| Item | Value |
|---|---|
| Engine | `58fba26` (perf-06-search-eval), `dirty=false`; `dist/` = `origin/main` `54fcfea`, engine 1.1.0, TypeScript 5.9.3 + analysis compiler 5.9.3-ksd.1 |
| Host | Linux 6.18.58.1-microsoft-standard-WSL2 x64, AMD Ryzen 7 8700F, 12 logical CPUs, 15 GiB, Node v24.21.0; load 1.45–1.49 |
| Runtime | private `HOME`, provisioned offline by `evals/perf/env.mjs` (`provisionRuntime`) |
| Corpora | `engine` = this repository at `ef574b6` (140 indexable files, 2,980 declarations); `corpus-b` = the second real TypeScript repository at `402a798` (113 indexable, 856 declarations; alias, no source recorded); `mono` = `tests/fixtures/mono` (19 indexable, 4 packages) |
| Repeat | Run twice. All relevance metrics were identical between the runs; latency moved within ±4 ms |

Raw records: `docs/research/perf-06/{engine,corpus-b,mono}-search-eval.json`. Each carries every case, its ranks and metrics, cold and warm samples, the environment, the host load and the determinism result.

## Results (limit 20)

| Corpus | Cases | Candidate recall | R@8 | R@20 | MRR | nDCG@8 | Cold p50/p95 ms | Warm p50/p95 ms |
|---|---|---|---|---|---|---|---|---|
| engine | 31 | 0.93 | 0.53 | 0.67 | 0.34 | 0.35 | 111 / 118 | 12 / 16 |
| corpus-b | 15 | 0.87 | 0.73 | 0.87 | 0.50 | 0.55 | 105 / 113 | 8 / 9 |
| mono | 9 | 0.83 | 0.83 | 0.83 | 0.67 | 0.71 | 100 / 107 | 4 / 4 |

By label (engine / corpus-b / mono):

| Label | n | Candidate recall | R@8 | MRR |
|---|---|---|---|---|
| exact | 6 / 4 / 2 | 1.00 / 1.00 / 1.00 | 1.00 / 1.00 / 1.00 | 1.00 / 1.00 / 1.00 |
| behavioral | 16 / 6 / – | 1.00 / 1.00 / – | 0.50 / 0.83 / – | 0.16 / 0.39 / – |
| ambiguous | 5 / 3 / – | 1.00 / 1.00 / – | 0.43 / 0.67 / – | 0.30 / 0.37 / – |
| cross-package | – / – / 5 | – / – / 1.00 | – / – / 1.00 | – / – / 0.73 |
| graph | 4 / 2 / 2 | 0.47 / 0.00 / 0.25 | 0.04 / 0.00 / 0.25 | 0.10 / 0.00 / 0.17 |

Holdout against dev on engine: R@8 0.63 against 0.48, MRR 0.35 against 0.34. The split holds 9 of 31 cases, too few for a gate on its own.

**Determinism: VERIFIED.** On every corpus, repeated runs gave identical bytes, and the cold index and the incremental index (one file deleted and restored) gave identical bytes.

## Reading

1. **Exact lookup is solved.** It holds rank 1 on 12 of 12 cases. PERF-07 must not lose this.
2. **Behavioral queries are the gap, and they are a ranking gap, not a recall gap.** Candidate recall is 1.00 on every behavioral and ambiguous case, but MRR on engine is 0.16. Six of 16 engine behavioral targets are absent from the top 20, although each is a candidate. One cause shows in every miss: a common word in the query (`tool`, `config`, `path`, `name`, `files`, `verdict`) matches a property or field name exactly, and the `exact` boost (+1000) puts those fields above the function that does the work. Example: `record a tool call in the audit log` ranks `SlowCallSummary.tool` first, and `recordAudit` is absent from the top 20. This is PERF-07's first target. [INFERENCE from the hit lists in the raw records; no ranking change was made or measured here.]
3. **Graph queries are out of reach for lexical search, as designed.** Candidate recall is 0.00–0.47. The callers of a declaration rarely share its words, so they are not candidates at all. These cases measure what graph reranking or RRF (PERF-07) would have to add. A gain on any other label is no evidence for graph reranking.
4. **corpus-b index scope.** Its Deno functions under `supabase/functions` are outside the index (no tsconfig owns them). So before any rank was read, 8 drafted cases there were dropped and 3 were trimmed to their indexed keys. This is a scope fact, not a ranking one. Whether those files should be indexed is a separate question for the owner.
5. **Latency is far inside the DESIGN §14 target.** Warm p95 is ≤ 16 ms, against the 300 ms warm-impact target. Cold-process p95 is ≤ 118 ms, almost all of it process start and probe.

## Thresholds (PROPOSED, the owner sets them)

PERF-07 keeps a ranking change only if all of these hold on the holdout split and on each corpus:

- exact: R@1 stays 1.00, with no regression on any exact case;
- behavioral + ambiguous: MRR improves by ≥ 0.10 absolute and R@8 does not drop;
- graph: reported separately, never averaged into the other labels;
- candidate recall does not drop on any label;
- determinism stays identical, both on repeat and cold against incremental;
- warm p95 stays ≤ 50 ms and cold-process p95 ≤ 200 ms on this host class.

## Agent tasks

`evals/search-agent.mjs` holds three find-the-code prompts on synthetic fixtures; no prompt names its target. Each transcript is scored for success (the final answer names the target symbol and its file), tokens (the sum of `usage` over assistant messages, `pi-catalog` `Usage`), file reads, tool calls, whether `ei_search` was used, and wall time. `--regrade <dir>` re-scores saved transcripts without a model.

- VERIFIED offline (`node --test evals/search-agent.test.mjs`): scoring on synthetic transcripts in the OMP `--mode json` event shape, the fixtures, and `--regrade`.
- Direct search on the fixtures (no model): the target ranks 1 on `refund-window` and `slug-collision`. On `retry-backoff`, `ei_search` returns only `logWebhookFailure`: the prompt's words do not match `nextAttemptDelayMs`. That makes it a hard case, where search alone is not enough.
- **NOT VERIFIED: the model run.** This host has no authorized eval home, and the brief forbids using the caller's login. Owner command (POSIX shell, after the setup in `docs/release-checklist.md` §1):

```sh
EI_EVAL_HOME="$EI_EVAL_HOME" EI_EVAL_MODEL=<model> node evals/search-agent.mjs
```

## Not verified

- Model-driven agent numbers (see above).
- macOS, and any repository larger than about 3,000 declarations.
- A third real corpus with a true cross-package target. `mono` is a fixture of 50 declarations, so its cross-package numbers are a smoke check, not a measure.
