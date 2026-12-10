# PERF-06 handoff

Branch `perf-06-search-eval` (worktree `../ksd-perf06`), from `perf-plan` `06f897f`. Nothing pushed.

## Done

- Round 1: labeled cases (`evals/search-eval-cases.mjs`, 55 cases, keys verified), harness (`evals/search-eval.mjs`), tests (`evals/search-eval.test.mjs`).
- Round 2: baseline on engine, corpus-b, mono (`docs/research/perf-06-baseline.md`, raw records in `docs/research/perf-06/`). Agent-task wiring (`evals/search-agent.mjs`, tests offline).
- Gates: `node --test evals/search-eval.test.mjs evals/search-agent.test.mjs evals/perf/*.test.mjs` 15/15; `node --test evals/run.test.mjs` 7/7; eslint and prettier clean on the new files.

## In progress

None. Round 3, the review by a different vendor, has not started.

## Next command

```sh
EI_EVAL_HOME="$EI_EVAL_HOME" EI_EVAL_MODEL=<model> node evals/search-agent.mjs
```

## Open questions

1. Set the thresholds proposed in `perf-06-baseline.md`.
2. Agent tasks: three prompts for now. Add more before PERF-07 uses them as a gate?
3. corpus-b's Deno functions are outside its index scope. Index them (which changes that repository's `ei.config.json`), or keep the set as it is?
4. Round 3 needs a reviewer from a different vendor; this lane was written by one model family only.
