// PERF-01 benchmark entry (docs/briefs/PERF-01-benchmark.md): pins the environment and the
// compilers, then runs every corpus through bench.mjs and writes raw evidence plus a summary.
//
//   node evals/perf/run.mjs [--corpora engine,work-sure,corpus-b,forms] [--runs 5]
//                           [--source work-sure=<path>] [--source corpus-b=<path>]
//                           [--cases cold,nodrift,...] [--differential 300] [--out <dir>] [--resume]
//
// `engine` and `forms` need no source; a git corpus without --source is skipped and recorded.
// `--resume` keeps every finished case of a cut-off run (a reboot) and measures only the rest.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CASES,
  DIFFERENTIAL_SIZE,
  MODES,
  cleanup,
  prepareCorpus,
  provision,
  runCorpus,
  scrub,
  setupCorpus,
} from './bench.mjs';
import { engineRoot, hostLoad, pinEnvironment, pinGit, summary, writeEvidence } from './env.mjs';

const KINDS = { engine: 'engine', 'work-sure': 'git', 'corpus-b': 'git', forms: 'generated' };

export function parseArgs(argv) {
  const opts = {
    corpora: Object.keys(KINDS),
    runs: 5,
    cases: CASES,
    differential: DIFFERENTIAL_SIZE,
    sources: {},
    out: join(engineRoot, 'docs/research/perf-01'),
    small: false,
    resume: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i + 1];
    if (argv[i] === '--corpora') opts.corpora = value.split(',');
    else if (argv[i] === '--runs') opts.runs = Number(value);
    else if (argv[i] === '--cases') opts.cases = value.split(',');
    else if (argv[i] === '--differential') opts.differential = Number(value);
    else if (argv[i] === '--out') opts.out = value;
    else if (argv[i] === '--source') {
      const [name, path] = value.split(/=(.*)/s);
      opts.sources[name] = path;
    } else if (argv[i] === '--resume') {
      opts.resume = true;
      i -= 1;
    } else if (argv[i] === '--small') {
      // The test fixture: the forms generator's small census.
      opts.small = true;
      i -= 1;
    } else throw new Error(`unknown argument: ${argv[i]}`);
    i += 1;
  }
  for (const name of opts.corpora) {
    if (KINDS[name] === undefined) throw new Error(`unknown corpus: ${name}`);
  }
  for (const name of opts.cases) {
    if (!CASES.includes(name)) throw new Error(`unknown case: ${name}`);
  }
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('--runs must be ≥ 1');
  return opts;
}

/** Median and range of wall and peak RSS per corpus, case and mode, from the raw records. */
export function tabulate(records) {
  const rows = [];
  const keys = new Set(records.map((r) => `${r.case}\u0000${r.mode}`));
  for (const key of keys) {
    const [caseName, mode] = key.split('\u0000');
    const runs = records.filter((r) => r.case === caseName && r.mode === mode);
    const ok = runs.filter((r) => r.exit === 0);
    const first = ok[0]?.result ?? {};
    rows.push({
      case: caseName,
      mode,
      runs: runs.length,
      failed: runs.length - ok.length,
      wallS: summary(ok.map((r) => r.timeWallS).filter((v) => v !== null)),
      peakRssMiB: summary(
        ok
          .map((r) => r.peakRssKb)
          .filter((v) => v !== null)
          .map((kb) => kb / 1024),
      ),
      resolveMs: summary(ok.map((r) => r.result.phases?.resolve).filter((v) => v !== undefined)),
      action: first.action ?? first.kind ?? null,
      resolvedFiles: summary(ok.map((r) => r.result.resolvedFiles).filter((v) => v !== undefined)),
      reResolvedFiles: summary(
        ok.map((r) => r.result.reResolvedFiles).filter((v) => typeof v === 'number'),
      ),
      problems: Math.max(0, ...ok.map((r) => r.result.problems?.length ?? 0)),
    });
  }
  return rows;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const scratch = mkdtempSync(join(tmpdir(), 'ksd-perf-01-'));
  const home = join(scratch, 'home');
  // Evidence replaces these roots with `<root>`; the account home last, as the broadest.
  const scrubRoots = { scratch, engine: engineRoot.replace(/\/$/, ''), home: userInfo().homedir };
  // Pinned before anything is written: evidence goes under docs/, which would mark the tree dirty,
  // and the corpus copies are removed once measured.
  const environment = pinEnvironment({ engine: engineRoot });
  const corpora = [];
  const summaryOut = { started: new Date().toISOString(), corpora: {}, skipped: [] };
  try {
    const pin = await provision(home);
    for (const name of opts.corpora) {
      const kind = KINDS[name];
      if (kind === 'git' && opts.sources[name] === undefined) {
        summaryOut.skipped.push({ name, reason: 'no --source given' });
        continue;
      }
      // One copy per compiler (see writeMode in bench.mjs), both from the same source commit.
      const roots = Object.fromEntries(
        MODES.map((mode) => {
          const base = join(scratch, mode);
          mkdirSync(base, { recursive: true });
          const spec = { name, kind, source: opts.sources[name], small: opts.small };
          return [mode, prepareCorpus(base, spec)];
        }),
      );
      const pinned = pinGit(roots.patched);
      corpora.push({ name, commit: pinned?.commit ?? null, dirty: pinned?.dirty ?? null });
      const corpus = setupCorpus(home, { name, kind, roots });
      const result = await runCorpus(home, corpus, pin, {
        runs: opts.runs,
        cases: opts.cases,
        outDir: opts.out,
        roots: scrubRoots,
        differential: opts.differential,
        resume: opts.resume,
      });
      const finished = new Date().toISOString();
      summaryOut.corpora[name] = {
        census: corpus.census,
        target: corpus.target === null ? null : { symbol: corpus.target.symbol },
        table: tabulate(result.records),
        oracles: result.oracles.map((o) => ({
          mode: o.mode,
          deepExit: o.deep.exit,
          differences: o.deep.differences.count,
          differentialExit: o.differential.exit,
          references: o.differential.report?.references ?? null,
          covered: o.differential.report?.covered ?? null,
          misses: o.differential.report?.missesCount ?? null,
          templateEqual: o.template.equal,
        })),
        profiles: result.profiles.map((p) => ({
          case: p.case,
          wallS: p.wallS,
          phases: p.phases,
          bucketsS: p.profile?.bucketsS ?? null,
          compilerTop: p.profile?.compilerTop.slice(0, 5) ?? null,
        })),
      };
      // One summary per corpus, written as soon as that corpus is done: a cut-off run (a reboot)
      // then still has the summary of everything it finished.
      const corpusSummary = {
        kind: 'perf-01-corpus',
        started: summaryOut.started,
        finished,
        environment: { ...environment, corpora: corpora.filter((c) => c.name === name) },
        compiler: pin,
        load: hostLoad(),
        corpus: summaryOut.corpora[name],
      };
      writeEvidence(opts.out, `${name}-summary`, scrub(corpusSummary, scrubRoots));
      cleanup(home, corpus);
    }
    summaryOut.finished = new Date().toISOString();
    summaryOut.environment = { ...environment, corpora };
    summaryOut.compiler = pin;
    summaryOut.load = hostLoad();
    const file = writeEvidence(opts.out, 'summary', scrub(summaryOut, scrubRoots));
    console.log(`summary ${file}`);
    return summaryOut;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const invoked =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invoked) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
