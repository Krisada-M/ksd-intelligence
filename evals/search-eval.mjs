// PERF-06 search evaluation harness (docs/briefs/PERF-06-search-eval.md, Rounds 1–2).
// Indexes disposable copies of the corpora, runs the labeled query set in a new
// process per query and warm in-process, and reports candidate recall, Recall@k,
// MRR, nDCG, latency and determinism per label and corpus. Node built-ins only.
//
// Usage:
//   node evals/search-eval.mjs [--corpora engine,corpus-b,mono] [--corpus-b-source <path>]
//                              [--out <dir>] [--verify]
// `--verify` only checks that every expected key of the selected corpora exists in
// the index (the pre-commit case check of the brief).
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases } from './search-eval-cases.mjs';
import {
  engineRoot,
  hostLoad,
  pinEnvironment,
  pinGit,
  provisionRuntime,
  summary,
  writeEvidence,
} from './perf/env.mjs';

/** CLI limit per run; Recall@8 and Recall@20 read the same hits list. */
export const LIMIT = 20;
const RECALL_KS = [8, 20];
/** Warm in-process samples per query. */
const WARM_ITERATIONS = 3;
/** The candidate set is every hit of querySearch without a cut: its `limit` only slices. */
const ALL_CANDIDATES = Number.MAX_SAFE_INTEGER;
/** Shared host lock of the measurement rules (docs/briefs/PERF-README.md). */
const HOST_LOCK = '/tmp/ksd-perf-host.lock';

/**
 * The corpora the query sets run on. `engine` is pinned to the wave base so a repeat indexes the
 * same snapshot; `corpus-b` is measured at the source's HEAD and pinned by the recorded commit;
 * `mono` is copied from the committed fixture (no Git pin), the third corpus because neither real
 * corpus has a cross-package target. `probeFile` is deleted and restored to turn the cold index
 * into an incremental one for the determinism check.
 */
const SPECS = [
  { name: 'engine', clone: true, commit: 'ef574b6', probeFile: 'src/core/kernel/glob.ts' },
  { name: 'corpus-b', clone: true, commit: null, probeFile: 'src/lib/utils/format.ts' },
  {
    name: 'mono',
    clone: false,
    source: join(engineRoot, 'tests/fixtures/mono'),
    probeFile: 'packages/payments/src/manual.ts',
  },
];

// ---------- metrics (exported for evals/search-eval.test.mjs) ----------

/** Share of the expected keys that appear in the top `k` ranked hits. */
export function recallAtK(symbols, expected, k) {
  const top = new Set(symbols.slice(0, k));
  return expected.filter((e) => top.has(e.key)).length / expected.length;
}

/** 1 / rank of the first expected hit, 0 when none appears. */
export function mrr(symbols, expected) {
  const rank = symbols.findIndex((s) => expected.some((e) => e.key === s));
  return rank < 0 ? 0 : 1 / (rank + 1);
}

/** nDCG@k with linear gains: sum(grade / log2(rank + 1)) over the ideal ordering. */
export function ndcg(symbols, expected, k) {
  const gradeByKey = new Map(expected.map((e) => [e.key, e.grade]));
  let dcg = 0;
  symbols.slice(0, k).forEach((symbol, index) => {
    const grade = gradeByKey.get(symbol) ?? 0;
    if (grade > 0) dcg += grade / Math.log2(index + 2);
  });
  let idcg = 0;
  expected
    .map((e) => e.grade)
    .sort((a, b) => b - a)
    .slice(0, k)
    .forEach((grade, index) => {
      idcg += grade / Math.log2(index + 2);
    });
  return idcg === 0 ? 0 : dcg / idcg;
}

/** Share of the expected keys present in the candidate set before ranking. */
export function candidateRecall(candidateKeys, expected) {
  return expected.filter((e) => candidateKeys.has(e.key)).length / expected.length;
}

/** First difference between two aligned runs of raw outputs; null when byte-identical. */
export function firstByteDiff(first, second) {
  const byId = new Map(second.map((run) => [run.id, run.bytes]));
  for (const run of first) {
    const other = byId.get(run.id);
    if (other === undefined) return `case ${run.id} missing from the second run`;
    if (other !== run.bytes) return `case ${run.id} produced different bytes`;
  }
  return null;
}

// ---------- harness plumbing ----------

const distCache = new Map();

async function loadDist(rel) {
  const url = pathToFileURL(join(engineRoot, 'dist', rel)).href;
  if (!distCache.has(url)) distCache.set(url, import(url));
  return distCache.get(url);
}

/**
 * One engine CLI call in a new process. `timed` runs it under the shared host lock and reports
 * the engine time without the lock wait, so the other lane's measurements cannot inflate it.
 */
function cli(home, args, { timed = false, timeoutMs = 600_000 } = {}) {
  const command = [join(engineRoot, 'dist/adapters/cli/main.js'), ...args];
  const env = { ...process.env, HOME: home };
  delete env.NODE_OPTIONS;
  if (!timed) {
    const started = performance.now();
    const run = spawnSync(process.execPath, command, {
      env,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ...run, ms: performance.now() - started };
  }
  // The lock is taken first; the timestamps around the engine run exclude the wait for it.
  const script =
    'exec 9>>"$0"; flock -w 7200 9; s=$(date +%s%N); "$@"; rc=$?; ' +
    'e=$(date +%s%N); printf "\\nSEARCHEVALNS=%s\\n" "$((e-s))" >&2; exit $rc';
  const run = spawnSync('bash', ['-c', script, HOST_LOCK, process.execPath, ...command], {
    env,
    encoding: 'utf8',
    timeout: timeoutMs + 7_200_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const ns = /SEARCHEVALNS=(\d+)/.exec(run.stderr ?? '')?.[1];
  return { ...run, ms: ns === undefined ? null : Number(ns) / 1e6 };
}

function searchRun(home, corpusDir, query, timed = false) {
  return cli(home, ['search', query, '--limit', String(LIMIT), '--json', '--root', corpusDir], {
    timed,
  });
}

/**
 * The candidate set before ranking, from the engine itself: `querySearch` gathers candidates,
 * scores them and only then cuts to `limit`, so an uncut call returns exactly the candidates.
 * No copy of the engine's SQL, so this cannot drift from what search does.
 */
export async function candidateKeys(db, impact, query) {
  const { querySearch } = await loadDist('core/search/lexical.js');
  return new Set(querySearch(db, impact, query, ALL_CANDIDATES).hits.map((hit) => hit.symbol));
}

function prepareCorpus(spec, scratch, sources) {
  const dir = join(scratch, spec.name);
  const source = sources[spec.name];
  if (source === undefined) throw new Error(`no source for corpus ${spec.name}`);
  if (spec.clone) {
    execFileSync('git', ['clone', '--local', '--no-hardlinks', '--quiet', source, dir]);
    if (spec.commit) execFileSync('git', ['-C', dir, 'checkout', '--quiet', spec.commit]);
  } else {
    cpSync(source, dir, { recursive: true });
  }
  let nodeModules = 'absent';
  if (existsSync(join(source, 'node_modules'))) {
    symlinkSync(join(source, 'node_modules'), join(dir, 'node_modules'));
    nodeModules = 'symlinked';
  }
  return { dir, nodeModules };
}

/** `init`, then one index build, so every later search answers from a fresh index. */
function indexCorpus(name, home, dir) {
  const init = cli(home, ['init', '--root', dir, '--json']);
  if (init.status !== 0) throw new Error(`${name}: init failed: ${init.stderr}`);
  const build = cli(home, ['index', '--root', dir, '--json']);
  if (build.status !== 0) throw new Error(`${name}: index failed: ${build.stderr}`);
}

/** Delete and restore one indexed file so the corpus runs on an incremental index. */
function incrementalUpdate(spec, home, dir, query) {
  const file = join(dir, spec.probeFile);
  const content = readFileSync(file);
  rmSync(file);
  const removed = searchRun(home, dir, query);
  if (removed.status !== 0) throw new Error(`${spec.name}: incremental update failed`);
  writeFileSync(file, content);
  const restored = searchRun(home, dir, query);
  if (restored.status !== 0) throw new Error(`${spec.name}: restore update failed`);
}

function parseHits(run, id) {
  if (run.status !== 0) return { error: `search exited ${run.status}` };
  try {
    const result = JSON.parse(run.stdout);
    if (!Array.isArray(result.hits)) {
      return { error: `no hits for ${id}: ${String(result.code ?? result.kind)}` };
    }
    return { hits: result.hits, totalMatches: result.totalMatches };
  } catch (error) {
    return { error: `unparseable output for ${id}: ${error.message}` };
  }
}

function mean(rows, pick) {
  const values = rows.map(pick).filter((value) => typeof value === 'number');
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

function metricsOf(rows) {
  return {
    n: rows.length,
    candidateRecall: mean(rows, (r) => r.candidateRecall),
    ...Object.fromEntries(
      RECALL_KS.map((k) => [`recallAt${k}`, mean(rows, (r) => r[`recallAt${k}`])]),
    ),
    mrr: mean(rows, (r) => r.mrr),
    ...Object.fromEntries(RECALL_KS.map((k) => [`ndcgAt${k}`, mean(rows, (r) => r[`ndcgAt${k}`])])),
  };
}

function groupRows(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const group = groups.get(row[key]) ?? [];
    group.push(row);
    groups.set(row[key], group);
  }
  return groups;
}

function fmt(value) {
  return value === null || value === undefined ? '  -  ' : value.toFixed(2);
}

function printLine(prefix, metrics) {
  console.log(
    `  ${prefix.padEnd(13)} n=${metrics.n}  cand ${fmt(metrics.candidateRecall)}  R@8 ${fmt(metrics.recallAt8)}  R@20 ${fmt(metrics.recallAt20)}  MRR ${fmt(metrics.mrr)}  nDCG@8 ${fmt(metrics.ndcgAt8)}`,
  );
}

function printTable(record) {
  const pin = record.corpus.commit === null ? 'no git' : record.corpus.commit.slice(0, 12);
  const overall = record.aggregates.overall;
  console.log(
    `${record.corpus.name} (${pin}, node_modules ${record.corpus.nodeModules}) · cases ${overall.n} · cand ${fmt(overall.candidateRecall)} · R@8 ${fmt(overall.recallAt8)} · R@20 ${fmt(overall.recallAt20)} · MRR ${fmt(overall.mrr)} · nDCG@8 ${fmt(overall.ndcgAt8)}`,
  );
  for (const [label, metrics] of Object.entries(record.aggregates.byLabel))
    printLine(label, metrics);
  for (const [split, metrics] of Object.entries(record.aggregates.bySplit)) {
    printLine(`split ${split}`, metrics);
  }
  const cold = record.latency.coldProcess;
  const warm = record.latency.warmInProcess;
  console.log(
    `  latency cold p50 ${cold.median.toFixed(0)} ms p95 ${cold.p95.toFixed(0)} ms · warm p50 ${warm.median.toFixed(0)} ms p95 ${warm.p95.toFixed(0)} ms`,
  );
  console.log(
    `  determinism repeat ${record.determinism.repeatedRunsIdentical ? 'identical' : 'DIFFERS'} · cold vs incremental ${record.determinism.coldVsIncrementalIdentical ? 'identical' : 'DIFFERS'}`,
  );
}

// ---------- run ----------

async function engineModules() {
  const workspace = await loadDist('core/engine/workspace.js');
  const session = await loadDist('core/impact/session.js');
  const search = await loadDist('core/search/lexical.js');
  const storage = await loadDist('storage/sqlite.js');
  return {
    loadWorkspace: workspace.loadWorkspace,
    ImpactSession: session.ImpactSession,
    runSearch: search.runSearch,
    openPublished: storage.openPublished,
  };
}

async function runCorpus(spec, corpusCases, scratch, home, sources, out) {
  const prepared = prepareCorpus(spec, scratch, sources);
  const dir = prepared.dir;
  indexCorpus(spec.name, home, dir);

  // Pass A: metrics and cold-process latency (a new process per query, under the host lock).
  const passA = corpusCases.map((c) => ({ id: c.id, run: searchRun(home, dir, c.query, true) }));
  // Pass B: repeated-run determinism.
  const passB = corpusCases.map((c) => ({ id: c.id, run: searchRun(home, dir, c.query) }));

  incrementalUpdate(spec, home, dir, corpusCases[0].query);
  // Absorb the restore update so every compared run reports a fresh index.
  const absorbed = searchRun(home, dir, corpusCases[0].query);
  if (absorbed.status !== 0) throw new Error(`${spec.name}: post-restore search failed`);
  const passC = corpusCases.map((c) => ({ id: c.id, run: searchRun(home, dir, c.query) }));

  const bytesOf = (pass) => pass.map((entry) => ({ id: entry.id, bytes: entry.run.stdout }));
  const determinism = {
    repeatedRunsIdentical: firstByteDiff(bytesOf(passA), bytesOf(passB)) === null,
    coldVsIncrementalIdentical: firstByteDiff(bytesOf(passA), bytesOf(passC)) === null,
    repeatFirstDiff: firstByteDiff(bytesOf(passA), bytesOf(passB)),
    coldVsIncrementalFirstDiff: firstByteDiff(bytesOf(passA), bytesOf(passC)),
  };

  // Warm in-process latency and the candidate set, both from the same engine dist.
  const { loadWorkspace, ImpactSession, runSearch, openPublished } = await engineModules();
  const workspace = await loadWorkspace(dir, home);
  const session = new ImpactSession(workspace, { waitAfterExpiry: true });
  const warmByCase = new Map();
  for (const c of corpusCases) {
    const samples = [];
    for (let i = 0; i < WARM_ITERATIONS; i++) {
      const started = performance.now();
      const outcome = await runSearch(session, { query: c.query, limit: LIMIT });
      samples.push(performance.now() - started);
      if (outcome.kind !== 'result') {
        throw new Error(`${spec.name}: warm search failed for ${c.id}: ${outcome.message}`);
      }
    }
    warmByCase.set(c.id, samples);
  }
  const db = openPublished(workspace.cacheDir);
  if (db === null) throw new Error(`${spec.name}: no published index after the run`);

  const rows = [];
  for (const [index, c] of corpusCases.entries()) {
    const parsed = parseHits(passA[index].run, c.id);
    const symbols = parsed.hits ? parsed.hits.map((hit) => hit.symbol) : [];
    const candidates = await candidateKeys(db, workspace.config.impact, c.query);
    const ranks = c.expected.map((e) => symbols.indexOf(e.key) + 1).filter((rank) => rank > 0);
    rows.push({
      id: c.id,
      label: c.label,
      split: c.split,
      query: c.query,
      expected: c.expected,
      totalMatches: parsed.totalMatches ?? null,
      firstExpectedRank: ranks.length === 0 ? 0 : Math.min(...ranks),
      candidateRecall: candidateRecall(candidates, c.expected),
      ...Object.fromEntries(
        RECALL_KS.map((k) => [`recallAt${k}`, recallAtK(symbols, c.expected, k)]),
      ),
      mrr: mrr(symbols, c.expected),
      ...Object.fromEntries(RECALL_KS.map((k) => [`ndcgAt${k}`, ndcg(symbols, c.expected, k)])),
      coldProcessMs: passA[index].run.ms,
      warmInProcessMs: warmByCase.get(c.id),
      ...(parsed.error ? { error: parsed.error } : {}),
    });
  }
  db.close();

  const pinned = pinGit(dir);
  const record = {
    kind: 'perf-06-search-eval',
    date: new Date().toISOString(),
    corpus: {
      name: spec.name,
      commit: pinned?.commit ?? null,
      dirty: pinned?.dirty ?? null,
      nodeModules: prepared.nodeModules,
      probeFile: spec.probeFile,
    },
    environment: pinEnvironment({
      engine: engineRoot,
      corpora: [{ name: spec.name, path: prepared.dir }],
    }),
    hostLoad: hostLoad(),
    limit: LIMIT,
    warmIterations: WARM_ITERATIONS,
    commands: [
      'node evals/search-eval.mjs --corpora <names> --corpus-b-source <path> --out <dir>, wrapped in the shared timing lock (docs/briefs/PERF-README.md)',
      'HOME=<private home> node dist/adapters/cli/main.js init --root <corpus copy> --json',
      `HOME=<private home> node dist/adapters/cli/main.js search <query> --limit ${LIMIT} --json --root <corpus copy>`,
    ],
    cases: rows,
    aggregates: {
      overall: metricsOf(rows),
      byLabel: Object.fromEntries([...groupRows(rows, 'label')].map(([l, g]) => [l, metricsOf(g)])),
      bySplit: Object.fromEntries([...groupRows(rows, 'split')].map(([s, g]) => [s, metricsOf(g)])),
    },
    latency: {
      coldProcess: summary(rows.map((r) => r.coldProcessMs).filter((ms) => ms !== null)),
      warmInProcess: summary(rows.flatMap((r) => r.warmInProcessMs)),
    },
    determinism,
  };
  const evidence = writeEvidence(out, `${spec.name}-search-eval`, record);
  printTable(record);
  return evidence;
}

async function verifyCorpus(spec, corpusCases, scratch, home, sources) {
  const { dir } = prepareCorpus(spec, scratch, sources);
  indexCorpus(spec.name, home, dir);
  const { loadWorkspace, openPublished } = await engineModules();
  const workspace = await loadWorkspace(dir, home);
  const db = openPublished(workspace.cacheDir);
  if (db === null) throw new Error(`${spec.name}: no published index`);
  const missing = [];
  const check = db.prepare('SELECT key FROM symbols WHERE key = ?');
  for (const c of corpusCases) {
    for (const e of c.expected) {
      if (check.get(e.key) === undefined) missing.push(`${c.id}: ${e.key}`);
    }
  }
  db.close();
  return missing;
}

function parseArgs(argv) {
  const opts = {
    corpora: null,
    corpusBSource: null,
    out: join(engineRoot, 'docs/research/perf-06'),
    verify: false,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--corpora') opts.corpora = argv[++i].split(',');
    else if (argv[i] === '--corpus-b-source') opts.corpusBSource = argv[++i];
    else if (argv[i] === '--out') opts.out = argv[++i];
    else if (argv[i] === '--verify') opts.verify = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const specs = (opts.corpora ?? SPECS.map((s) => s.name)).map((name) => {
    const spec = SPECS.find((s) => s.name === name);
    if (spec === undefined) throw new Error(`unknown corpus: ${name}`);
    return spec;
  });
  const sources = Object.fromEntries(
    specs.map((spec) => [
      spec.name,
      spec.name === 'corpus-b' ? opts.corpusBSource : (spec.source ?? engineRoot),
    ]),
  );
  if (specs.some((s) => s.name === 'corpus-b') && !opts.corpusBSource) {
    throw new Error('corpus-b needs --corpus-b-source <path to the second TypeScript repository>');
  }
  const scratch = mkdtempSync(join(tmpdir(), 'ksd-perf-06-'));
  const home = join(scratch, 'home');
  const callerHome = process.env.HOME;
  try {
    const runtime = await provisionRuntime(home);
    if (!runtime.ok) throw new Error(`runtime provisioning failed: ${JSON.stringify(runtime)}`);
    // In-process engine calls resolve the cache under HOME like the CLI children do.
    process.env.HOME = home;
    const check = cli(home, ['setup', '--check']);
    if (!/ready/.test(check.stdout)) throw new Error('setup --check did not report ready');
    const selected = (spec) => {
      const corpusCases = cases.filter((c) => c.corpus === spec.name);
      if (corpusCases.length === 0) throw new Error(`no cases for corpus ${spec.name}`);
      return corpusCases;
    };
    if (opts.verify) {
      let missing = [];
      for (const spec of specs) {
        missing = [
          ...missing,
          ...(await verifyCorpus(spec, selected(spec), scratch, home, sources)),
        ];
      }
      if (missing.length > 0) {
        for (const line of missing) console.log(`MISSING ${line}`);
        process.exitCode = 1;
      } else console.log('all expected keys exist');
      return;
    }
    mkdirSync(opts.out, { recursive: true });
    for (const spec of specs) {
      const evidence = await runCorpus(spec, selected(spec), scratch, home, sources, opts.out);
      console.log(`  record ${evidence}`);
    }
  } finally {
    process.env.HOME = callerHome;
    rmSync(scratch, { recursive: true, force: true });
  }
}

const invoked =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
