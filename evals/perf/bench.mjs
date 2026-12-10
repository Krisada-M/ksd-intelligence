// PERF-01 benchmark library (docs/briefs/PERF-01-benchmark.md): disposable corpora, the real
// CLI under the serialized host lock, alternating stock and patched compilers, oracles and CPU
// profiles. evals/perf/env.mjs stays the only shared helper (PERF-README measurement rules).

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { engineRoot, hostLoad, provisionRuntime, writeEvidence } from './env.mjs';

const CLI = join(engineRoot, 'dist/adapters/cli/main.js');
const PROFILE_ENTRY = join(engineRoot, 'evals/perf/profile-index.mjs');
const HOST_LOCK = '/tmp/ksd-perf-host.lock';
const { ANALYSIS_COMPILER_SHA, STOCK_COMPILER_SHA } = await import(
  pathToFileURL(join(engineRoot, 'dist/core/indexing/compiler-pin.js')).href
);

export const CASES = ['cold', 'nodrift', 'body', 'signature', 'add', 'delete', 'rename', 'config'];
// Alternation order: the production default first, the workspace opt-in second.
export const MODES = ['patched', 'stock'];
export const DIFFERENTIAL_SIZE = 300;
const PROBE_WORDS = [
  'config',
  'run',
  'main',
  'init',
  'parse',
  'error',
  'field',
  'model',
  'status',
  'prefs',
  'index',
  'test',
  'string',
  'bridge',
  'help',
  'data',
];

const sh = (value) => JSON.stringify(String(value));
const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

/**
 * The serialized CLI call. flock keeps the host single-tenant across lanes (wall time minus the
 * parsed lock wait is the engine wall), the inner timeout bounds a wedged run, and the pkill
 * drops the idle engine child a query leaves behind so the next measurement starts clean.
 */
export function runCli(home, args, options = {}) {
  const timeoutS = options.timeoutS ?? 900;
  const rssDir = mkdtempSync(join(tmpdir(), 'ei-perf-rss-'));
  const rssFile = join(rssDir, 'time');
  const script = [
    `exec 9>>${sh(HOST_LOCK)}`,
    't0=$(date +%s%N)',
    'flock -w 7200 9',
    't1=$(date +%s%N)',
    'printf \'BENCHLOCKNS=%s\\n\' "$((t1-t0))" >&2',
    `timeout -k 15 ${timeoutS} /usr/bin/time -f '%e %M' -o ${sh(rssFile)} ${sh(process.execPath)} ${(options.nodeArgs ?? []).map(sh).join(' ')} ${sh(options.entry ?? CLI)} ${args.map(sh).join(' ')}`,
    'rc=$?',
    `pkill -9 -f ${sh(`${join(engineRoot, 'dist/core/engine/child')}[.]js`)} >/dev/null 2>&1 || true`,
    'exit $rc',
  ].join('\n');
  const env = { ...process.env, HOME: home };
  // A polluted ambient NODE_OPTIONS or EI_DISABLED would change what is measured.
  delete env.NODE_OPTIONS;
  delete env.EI_DISABLED;
  if (options.nodeArgs !== undefined && options.entry === undefined) {
    throw new Error('nodeArgs belong to a custom entry; the CLI runs unprofiled');
  }
  const started = performance.now();
  const res = spawnSync('bash', ['-c', script], {
    env,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    timeout: (7200 + timeoutS + 60) * 1000,
  });
  const wallS = (performance.now() - started) / 1000;
  const lockWaitS = Number(/BENCHLOCKNS=(\d+)/.exec(res.stderr ?? '')?.[1] ?? 0) / 1e9;
  let timeWallS = null;
  let peakRssKb = null;
  try {
    const [elapsed, rss] = readFileSync(rssFile, 'utf8').trim().split(/\s+/);
    timeWallS = Number(elapsed);
    peakRssKb = Number(rss);
  } catch {
    // A killed run writes no time(1) line; wall minus lock wait stands in for the summary.
  } finally {
    rmSync(rssDir, { recursive: true, force: true });
  }
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    // Not a --json command, or a killed run.
  }
  return {
    exit: res.status,
    signal: res.signal,
    stdout: res.stdout,
    stderr: res.stderr,
    wallS,
    lockWaitS,
    timeWallS,
    peakRssKb,
    json,
  };
}

/** Replaces every known absolute root with its alias; evidence carries no personal path. */
export function scrub(value, roots) {
  let text = JSON.stringify(value);
  for (const [, path] of Object.entries(roots).sort((a, b) => b[1].length - a[1].length)) {
    text = text.split(path).join('<root>');
  }
  return JSON.parse(text);
}

function runtimeDir(home, version) {
  return join(home, '.cache/ksd-intelligence/runtime', `typescript-${version}`);
}

export function analysisCompilerPath(home, pin) {
  return join(runtimeDir(home, pin.version), 'node_modules/typescript/lib', pin.analysisCompiler);
}

/** The isolated runtime plus the compiler identity the pin demands (brief: name and SHA-256). */
export async function provision(home) {
  const runtime = await provisionRuntime(home);
  if (runtime.ok !== true) throw new Error(`runtime setup failed: ${JSON.stringify(runtime)}`);
  const dir = runtimeDir(home, runtime.version);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (manifest.sha256 !== STOCK_COMPILER_SHA) {
    throw new Error(`provisioned stock compiler sha mismatch: ${String(manifest.sha256)}`);
  }
  const analysisPath = join(dir, 'node_modules/typescript/lib', runtime.analysisCompiler);
  const analysisSha256 = sha256File(analysisPath);
  if (analysisSha256 !== ANALYSIS_COMPILER_SHA) {
    throw new Error(`provisioned analysis compiler sha mismatch: ${analysisSha256}`);
  }
  const check = runCli(home, ['setup', '--check'], { timeoutS: 120 });
  return {
    version: runtime.version,
    stockSha256: manifest.sha256,
    analysisCompiler: runtime.analysisCompiler,
    analysisSha256,
    setupCheckExit: check.exit,
  };
}

/** A disposable copy of a corpus under the OS temp directory (contract: never the source tree). */
export function prepareCorpus(baseDir, spec) {
  const root = join(baseDir, spec.name);
  if (spec.kind === 'engine') {
    git('clone', '--local', '--no-hardlinks', '--quiet', engineRoot, root);
    cpSync(join(engineRoot, 'node_modules'), join(root, 'node_modules'), {
      recursive: true,
      verbatimSymlinks: true,
    });
  } else if (spec.kind === 'git') {
    git('clone', '--local', '--no-hardlinks', '--quiet', spec.source, root);
  } else {
    const generated = spawnSync(
      process.execPath,
      [
        join(engineRoot, 'tests/fixtures/resolve-perf/generate.mjs'),
        ...(spec.small === true ? ['--small'] : []),
      ],
      { encoding: 'utf8' },
    );
    if (generated.status !== 0) throw new Error(`fixture generator failed: ${generated.stderr}`);
    // A generated corpus gets a Git history so the census lists it the way it lists a real
    // repository (git, not a directory walk) and every case reads the same file set.
    cpSync(generated.stdout.trim(), root, { recursive: true });
    rmSync(generated.stdout.trim(), { recursive: true, force: true });
    git('-C', root, 'init', '-q', '-b', 'main');
    git('-C', root, 'add', '.');
    git(
      '-C',
      root,
      '-c',
      'user.name=bench',
      '-c',
      'user.email=bench@example.invalid',
      'commit',
      '-qm',
      'fixture',
    );
  }
  return root;
}

/** The stock `typescript` package the corpus resolves, or null when it resolves none. */
export function resolveStock(root) {
  try {
    const require = createRequire(join(root, 'package.json'));
    const path = require.resolve('typescript');
    const pkg = JSON.parse(readFileSync(join(dirname(dirname(path)), 'package.json'), 'utf8'));
    return { version: pkg.version, path, sha256: sha256File(path) };
  } catch {
    return null;
  }
}

/**
 * Stock mode resolves the corpus's own compiler; where the corpus carries none (or not the
 * pinned one), the hash-verified stock package next to dist/ is linked in (brief rule).
 */
function ensureStock(corpus) {
  let stock = resolveStock(corpus.root);
  const pinned = stock !== null && stock.version === '5.9.3' && stock.sha256 === STOCK_COMPILER_SHA;
  if (!pinned) {
    if (stock !== null) {
      rmSync(join(corpus.root, 'node_modules/typescript'), { recursive: true, force: true });
    }
    mkdirSync(join(corpus.root, 'node_modules'), { recursive: true });
    symlinkSync(
      join(engineRoot, 'node_modules/typescript'),
      join(corpus.root, 'node_modules/typescript'),
      'dir',
    );
    // A linked package must not show up as a file the census or the oracles walk.
    excludeLocally(corpus.root, '/node_modules/');
    stock = resolveStock(corpus.root);
    if (stock === null || stock.sha256 !== STOCK_COMPILER_SHA) {
      throw new Error(`stock compiler not resolvable for corpus ${corpus.name}`);
    }
    return { ...stock, linked: true };
  }
  return { ...stock, linked: false };
}

/** Adds a pattern to the copy's own `.git/info/exclude`; the corpus's tracked files stay as they are. */
function excludeLocally(root, pattern) {
  const file = join(root, '.git/info/exclude');
  if (!existsSync(join(root, '.git'))) return;
  mkdirSync(dirname(file), { recursive: true });
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (!text.split('\n').includes(pattern)) writeFileSync(file, `${text}\n${pattern}\n`);
}

/**
 * Each compiler gets its own copy of the corpus with a fixed config: stock sets
 * `impact.useWorkspaceTypescript: true`, patched keeps the corpus's own config. The flag is part
 * of the config hash (DESIGN §6.2.1), so switching it in one copy would force a cold rebuild
 * before every case and the edit cases would time that rebuild.
 */
function writeMode(copy, mode) {
  const config = existsSync(copy.configPath)
    ? JSON.parse(readFileSync(copy.configPath, 'utf8'))
    : {};
  if (mode === 'patched' && config.impact?.useWorkspaceTypescript !== true) return;
  config.impact = { ...config.impact, useWorkspaceTypescript: mode === 'stock' };
  writeFileSync(copy.configPath, `${JSON.stringify(config, null, 2)}\n`);
}

function indexOrThrow(home, copy, what) {
  const build = runCli(home, ['index', '--root', copy.root, '--json'], { timeoutS: 3600 });
  if (build.exit !== 0 || build.json?.action === undefined) {
    throw new Error(`${what} failed (${copy.root}): ${build.stdout.slice(0, 300)}`);
  }
  return build.json;
}

/**
 * Prepares one copy per compiler: stock compiler resolution, `ei init`, the mode's config and a
 * first build, so later cases start from a published index; then picks one edit target from the
 * patched copy (the same file in both).
 */
export function setupCorpus(home, { name, kind, roots }) {
  const corpus = { name, kind, copies: {}, target: null };
  for (const mode of MODES) {
    const root = roots[mode];
    const copy = { root, configPath: join(root, 'ei.config.json'), repoId: null };
    if (mode === 'stock') corpus.stock = ensureStock({ name, root });
    // `ei init` writes ei.config.json into the copy; keep it out of `git status`.
    excludeLocally(root, '/ei.config.json');
    const init = runCli(home, ['init', '--root', root, '--json'], { timeoutS: 300 });
    if (init.exit !== 0 || init.json?.repoId === undefined) {
      throw new Error(`init failed for ${name} (${mode}): ${init.stdout.slice(0, 300)}`);
    }
    copy.repoId = String(init.json.repoId);
    writeMode(copy, mode);
    const build = indexOrThrow(home, copy, `first ${mode} build of ${name}`);
    if (mode === 'patched') {
      corpus.census = {
        scanned: build.census?.scanned ?? null,
        indexable: build.census?.indexable ?? null,
        orphan: build.census?.orphan ?? null,
        unindexed: build.census?.unindexed ?? null,
      };
    }
    corpus.copies[mode] = copy;
  }
  corpus.target = pickTarget(home, corpus.copies.patched);
  // Without a target every edit case would time an unchanged tree and look like a result.
  if (corpus.target === null) throw new Error(`no edit target found in corpus ${name}`);
  return corpus;
}

/** Files the index marks global: any change to one is a full rebuild by design (§6.2.1). */
function globalFiles(home, copy) {
  const db = new DatabaseSync(join(home, '.cache/ksd-intelligence', copy.repoId, 'index.sqlite'), {
    readOnly: true,
  });
  try {
    return new Set(
      db
        .prepare('SELECT file FROM file_index WHERE global = 1')
        .all()
        .map((row) => String(row.file)),
    );
  } finally {
    db.close();
  }
}

/**
 * The edit target: a top-level declaration in a TypeScript file that is not global. An edit to a
 * global file is a full rebuild by design (DESIGN §6.2.1), so it would time `cold` again.
 */
function pickTarget(home, copy) {
  const global = globalFiles(home, copy);
  for (const word of PROBE_WORDS) {
    // 20 is the CLI's maximum (TOOLS §7); a larger limit is an input error, not more hits.
    const result = runCli(home, ['search', word, '--limit', '20', '--root', copy.root, '--json']);
    if (result.exit !== 0 || !Array.isArray(result.json?.hits)) {
      throw new Error(`target search failed: ${result.stdout.slice(0, 200)}`);
    }
    const hits = result.json.hits;
    const kindRank = (hit) =>
      hit.declarationKind === 'function' ? 0 : hit.declarationKind === 'class' ? 1 : 2;
    const top = hits.filter(
      (hit) =>
        !hit.symbol.split('#').at(-1).includes('.') &&
        /\.tsx?$/.test(hit.span?.file ?? '') &&
        !global.has(hit.span.file),
    );
    if (top.length === 0) continue;
    const candidates = top
      .slice()
      .sort(
        (a, b) =>
          (b.exported === true) - (a.exported === true) ||
          kindRank(a) - kindRank(b) ||
          (b.callers ?? 0) - (a.callers ?? 0) ||
          (b.score ?? 0) - (a.score ?? 0),
      );
    const best = candidates[0];
    return {
      probeWord: word,
      symbol: best.symbol,
      name: String(best.symbol.split('#').at(-1)).split('.').at(-1),
      file: best.span?.file ?? null,
      kind: best.declarationKind,
      callers: best.callers ?? 0,
      exported: best.exported === true,
    };
  }
  return null;
}

function editBody(corpus, target) {
  const file = join(corpus.root, target.file);
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, `${original}\n// perf-01 bench body edit\n`);
  return { applied: 'comment', revert: () => writeFileSync(file, original) };
}

function editSignature(corpus, target) {
  const file = join(corpus.root, target.file);
  const original = readFileSync(file, 'utf8');
  const probe = [
    '\nexport function benchSignatureProbe(): number {',
    `  return typeof ${target.name} === 'undefined' ? 0 : 1;`,
    '}\n',
  ].join('\n');
  writeFileSync(file, original + probe);
  return { applied: 'exported probe function', revert: () => writeFileSync(file, original) };
}

function editAdd(corpus, target) {
  const dir = dirname(join(corpus.root, target.file));
  const file = join(dir, 'bench-added.ts');
  const specifier = basename(target.file).replace(/\.(ts|tsx)$/, '');
  const content = [
    `import { ${target.name} } from './${specifier}';`,
    '',
    'export function benchAddedProbe(): number {',
    `  return typeof ${target.name} === 'undefined' ? 0 : 1;`,
    '}\n',
  ].join('\n');
  writeFileSync(file, content);
  return { applied: 'new file', revert: () => rmSync(file, { force: true }) };
}

function editDelete(corpus, target) {
  const file = join(corpus.root, target.file);
  const original = readFileSync(file, 'utf8');
  rmSync(file);
  return { applied: 'file removed', revert: () => writeFileSync(file, original) };
}

function editRename(corpus, target) {
  const file = join(corpus.root, target.file);
  const moved = `${file}.bench-rename.ts`;
  renameSync(file, moved);
  return { applied: 'file renamed', revert: () => renameSync(moved, file) };
}

function editConfig(corpus) {
  const original = readFileSync(corpus.configPath, 'utf8');
  const config = JSON.parse(original);
  config.impact = {
    ...config.impact,
    // An include-shape change with no matching file: forces the cold rebuild of a config
    // change without moving the census, so the case measures only the rebuild.
    exclude: [...(config.impact?.exclude ?? []), '**/bench-no-such-path/**'],
  };
  writeFileSync(corpus.configPath, `${JSON.stringify(config, null, 2)}\n`);
  return {
    applied: 'impact.exclude pattern added',
    revert: () => writeFileSync(corpus.configPath, original),
  };
}

const EDITORS = {
  body: editBody,
  signature: editSignature,
  add: editAdd,
  delete: editDelete,
  rename: editRename,
  config: editConfig,
};

function editFor(corpus, target, caseName) {
  const editor = EDITORS[caseName];
  if (editor === undefined) throw new Error(`no edit for case ${caseName}`);
  return editor(corpus, target);
}

function indexResult(json) {
  if (json?.action === undefined)
    return { kind: 'unparsed', shape: json === null ? 'non-JSON' : 'unexpected' };
  const drift = json.drift ?? {};
  return {
    kind: 'index',
    action: json.action,
    reason: json.reason,
    drift,
    resolvedFiles: json.resolvedFiles,
    // D50 propagation: resolved files beyond the drifted ones themselves.
    reResolvedFiles:
      json.action === 'update'
        ? Math.max(0, (json.resolvedFiles ?? 0) - (drift.added ?? 0) - (drift.changed ?? 0))
        : null,
    programs: json.programs,
    census: {
      scanned: json.census?.scanned,
      indexable: json.census?.indexable,
      orphan: json.census?.orphan,
      unindexed: json.census?.unindexed,
      reasons: json.census?.reasons,
    },
    counts: json.counts,
    problems: json.problems,
    phases: json.phases,
  };
}

function impactResult(json) {
  const answer = Array.isArray(json) ? json[0] : json;
  if (answer?.target !== undefined) {
    return {
      kind: 'result',
      target: answer.target,
      byDepthCounts: (answer.byDepth ?? []).map((depth) => depth.length),
      tests: (answer.tests ?? []).length,
      verdictLevel: answer.verdict?.level ?? null,
      completeness: answer.completeness?.status ?? null,
      completenessReasons: answer.completeness?.reasons ?? [],
      freshness: answer.freshness ?? null,
      scannedFiles: answer.scannedFiles ?? null,
    };
  }
  return {
    kind: answer?.kind ?? 'unparsed',
    code: answer?.code ?? null,
    message: answer?.message ?? null,
  };
}

/**
 * One measured run of one case on the copy of `mode`. Before every case but `cold`, an unmeasured
 * index absorbs whatever the previous case left (its revert), so the measured command starts from
 * a published index that matches the tree.
 */
export function runCaseRun(home, corpus, caseName, mode, run, options = {}) {
  const copy = corpus.copies[mode];
  if (caseName !== 'cold') indexOrThrow(home, copy, `pre-case index (${caseName} ${mode})`);
  const edit =
    caseName === 'cold' || caseName === 'nodrift' ? null : editFor(copy, corpus.target, caseName);
  const args =
    caseName === 'cold'
      ? ['index', '--full', '--root', copy.root, '--json']
      : caseName === 'nodrift'
        ? ['impact', corpus.target.symbol, '--root', copy.root, '--json']
        : ['index', '--root', copy.root, '--json'];
  let measured;
  try {
    measured = runCli(home, args, { timeoutS: options.timeoutS ?? 900 });
  } finally {
    edit?.revert();
  }
  return {
    corpus: corpus.name,
    case: caseName,
    mode,
    run,
    command: args.join(' ').split(copy.root).join('<corpus>'),
    edit: edit?.applied ?? null,
    at: new Date().toISOString(),
    load: hostLoad(),
    exit: measured.exit,
    wallS: measured.wallS,
    lockWaitS: measured.lockWaitS,
    timeWallS: measured.timeWallS,
    peakRssKb: measured.peakRssKb,
    result: caseName === 'nodrift' ? impactResult(measured.json) : indexResult(measured.json),
  };
}

/**
 * The adversarial template patterns of tests/packaging/compiler-reduction.test.js, run against
 * the indexing compiler of the mode and the stock package the corpus resolves.
 */
export async function templateOracle(corpus, mode, analysisPath) {
  const forms = Array.from({ length: 40 }, (_, i) => `\`row${i}.\${number}\``);
  const long = 'x'.repeat(80);
  forms.push('`${string}:end`', '`${number}`', 'Uppercase<string>', `\`${long}A\${number}\``);
  const values = ['row12.3', 'row12.no', '42', 'HELLO', '📱:end', `${long}B1`, `${long}A2`];
  const stockPath = corpus.stock.path;
  const indexingPath = mode === 'stock' ? stockPath : analysisPath;
  const dir = mkdtempSync(join(tmpdir(), 'ei-perf-union-'));
  try {
    const input = join(dir, 'input.ts');
    writeFileSync(
      input,
      `type U = ${[...forms, ...values.map((v) => JSON.stringify(v))].join(' | ')};`,
    );
    const members = async (compilerPath) => {
      const ts = (await import(pathToFileURL(compilerPath).href)).default;
      const program = ts.createProgram([input, join(dirname(compilerPath), 'lib.es5.d.ts')], {
        noLib: true,
      });
      const checker = program.getTypeChecker();
      const alias = program.getSourceFile(input).statements[0];
      return checker
        .getTypeFromTypeNode(alias.type)
        .types.map((t) => checker.typeToString(t))
        .sort();
    };
    const stock = await members(stockPath);
    const indexing = await members(indexingPath);
    let firstDifference = null;
    for (let i = 0; i < Math.max(stock.length, indexing.length); i++) {
      if (stock[i] !== indexing[i]) {
        firstDifference = { at: i, stock: stock[i] ?? null, indexing: indexing[i] ?? null };
        break;
      }
    }
    return {
      equal: firstDifference === null,
      stockMembers: stock.length,
      indexingMembers: indexing.length,
      firstDifference,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Oracles per corpus and compiler: deep equality, the stock differential and the templates. */
export async function runOracles(home, corpus, mode, pin, options = {}) {
  const differential = options.differential ?? DIFFERENTIAL_SIZE;
  const copy = corpus.copies[mode];
  const deep = runCli(home, ['doctor', '--deep', '--root', copy.root, '--json'], {
    timeoutS: options.timeoutS ?? 3600,
  });
  const diff = runCli(
    home,
    ['doctor', '--deep', '--differential', String(differential), '--root', copy.root, '--json'],
    { timeoutS: options.timeoutS ?? 3600 },
  );
  const template = await templateOracle(corpus, mode, analysisCompilerPath(home, pin));
  const report = diff.json?.differential ?? null;
  return {
    mode,
    deep: {
      exit: deep.exit,
      wallS: deep.wallS,
      updateAction: deep.json?.update?.action ?? null,
      coldAction: deep.json?.cold?.action ?? null,
      differences: {
        count: deep.json?.differences?.count ?? null,
        onlyActive: (deep.json?.differences?.onlyActive ?? []).slice(0, 3),
        onlyCold: (deep.json?.differences?.onlyCold ?? []).slice(0, 3),
      },
      counterDifferences: deep.json?.counterDifferences ?? null,
    },
    differential: {
      exit: diff.exit,
      wallS: diff.wallS,
      report:
        report === null
          ? null
          : {
              declarations: report.declarations,
              references: report.references,
              covered: report.covered,
              coveredBy: report.coveredBy,
              skipped: report.skipped,
              docOnly: report.docOnly,
              missesCount: report.misses.length,
              // Source text of a miss line stays out of evidence (AGENTS.md); the location does not.
              misses: report.misses.slice(0, 20).map((miss) => ({
                declaration: miss.declaration,
                file: miss.file,
                line: miss.line,
              })),
            },
    },
    template,
  };
}

/**
 * One CPU profile of a cold build or the signature-edit case, on the patched copy; profiling is
 * never a timing run.
 */
export function runProfile(home, corpus, caseName, options = {}) {
  const copy = corpus.copies.patched;
  if (caseName !== 'cold') indexOrThrow(home, copy, `profile pre-case index (${caseName})`);
  const edit = caseName === 'cold' ? null : editFor(copy, corpus.target, 'signature');
  const dir = mkdtempSync(join(tmpdir(), 'ei-perf-prof-'));
  let outcome;
  try {
    const compiler = analysisCompilerPath(home, options.pin);
    const args = [home, copy.root, compiler, ...(caseName === 'cold' ? ['--full'] : [])];
    const run = runCli(home, args, {
      entry: PROFILE_ENTRY,
      nodeArgs: ['--cpu-prof', `--cpu-prof-dir=${dir}`],
      timeoutS: options.timeoutS ?? 3600,
    });
    const profile = pickChildProfile(dir);
    outcome = {
      case: caseName,
      exit: run.exit,
      wallS: run.wallS,
      indexAction: run.json?.action ?? null,
      phases: run.json?.phases ?? null,
      resolvedFiles: run.json?.resolvedFiles ?? null,
      profile: profile === null ? null : analyzeProfile(profile),
    };
    if (outcome.exit !== 0 || outcome.profile === null) {
      throw new Error(`profile run failed (${caseName}): ${run.stderr.slice(-300)}`);
    }
  } finally {
    edit?.revert();
    rmSync(dir, { recursive: true, force: true });
  }
  return outcome;
}

function pickChildProfile(dir) {
  let best = null;
  const files = readdirSync(dir).filter((name) => name.endsWith('.cpuprofile'));
  for (const name of files) {
    const data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    const isChild = (data.nodes ?? []).some((node) =>
      String(node.callFrame?.url).includes('/dist/core/engine/child.js'),
    );
    const samples = (data.samples ?? []).length;
    if (
      best === null ||
      (isChild && !best.isChild) ||
      (isChild === best.isChild && samples > best.samples)
    ) {
      best = { data, isChild, samples };
    }
  }
  return best?.data ?? null;
}

function bucketOf(url) {
  const where = String(url);
  if (where.includes('typescript-5.9.3-ksd') || where.endsWith('/typescript.js')) return 'compiler';
  if (where.includes('/dist/core/')) return 'engine';
  if (where.includes('/dist/') || where.includes('sqlite')) return 'store';
  if (where.startsWith('node:') || where.includes('/internal/')) return 'node';
  if (where === '') return 'native';
  return 'other';
}

/**
 * Self time per function, bucketed by module. Phase wall times come from the run's own JSON;
 * the buckets say where the CPU actually went (heuristic attribution, labelled as such).
 */
function analyzeProfile(data) {
  const nodes = new Map((data.nodes ?? []).map((node) => [node.id, node]));
  const selfUs = new Map();
  const samples = data.samples ?? [];
  const deltas = data.timeDeltas ?? [];
  let totalUs = 0;
  for (let i = 0; i < samples.length; i++) {
    const us = Math.max(0, deltas[i] ?? 0);
    totalUs += us;
    const node = nodes.get(samples[i]);
    if (node === undefined) continue;
    selfUs.set(node.id, (selfUs.get(node.id) ?? 0) + us);
  }
  const byFunction = [];
  for (const [id, us] of selfUs) {
    const node = nodes.get(id);
    byFunction.push({
      fn: node.callFrame.functionName || '(anonymous)',
      url: node.callFrame.url,
      selfS: us / 1e6,
    });
  }
  const byBucket = {};
  for (const entry of byFunction) {
    const bucket = bucketOf(entry.url);
    byBucket[bucket] = (byBucket[bucket] ?? 0) + entry.selfS;
  }
  const top = byFunction.sort((a, b) => b.selfS - a.selfS).slice(0, 12);
  const compilerTop = byFunction
    .filter((entry) => bucketOf(entry.url) === 'compiler')
    .sort((a, b) => b.selfS - a.selfS)
    .slice(0, 8);
  const scrubbed = (list) => list.map((entry) => ({ fn: entry.fn, selfS: entry.selfS }));
  return {
    samples: samples.length,
    totalS: totalUs / 1e6,
    bucketsS: byBucket,
    top: scrubbed(top),
    compilerTop: scrubbed(compilerTop),
  };
}

/** Removes both copies and their index caches under the private home. */
export function cleanup(home, corpus) {
  for (const copy of Object.values(corpus.copies)) {
    rmSync(join(home, '.cache/ksd-intelligence', copy.repoId), { recursive: true, force: true });
    rmSync(copy.root, { recursive: true, force: true });
  }
}

/**
 * One corpus end to end: every case, `runs` times, the two compilers alternating within each
 * run; then the oracles per compiler and the two profiles. Evidence is rewritten after each case,
 * so with `resume` a run that was cut off (a reboot, a quota stop) keeps every finished case and
 * redoes only the rest. A case counts as finished when the evidence holds all its records and
 * none failed; the oracles and the profiles always run again.
 */
export async function runCorpus(
  home,
  corpus,
  pin,
  { runs, cases = CASES, modes = MODES, outDir, roots, timeoutS, differential, resume = false },
) {
  const kept = resume ? finishedCases(outDir, corpus, cases, runs, modes) : new Map();
  let records = [...kept.values()].flat();
  for (const caseName of cases) {
    if (kept.has(caseName)) {
      console.error(`${corpus.name} ${caseName}: kept from the previous run`);
      continue;
    }
    for (let run = 1; run <= runs; run++) {
      // Alternate which compiler goes first, so neither always runs on a warmer page cache.
      const order = run % 2 === 1 ? modes : [...modes].reverse();
      for (const mode of order) {
        const record = runCaseRun(home, corpus, caseName, mode, run, { timeoutS });
        records.push(record);
        console.error(
          `${corpus.name} ${caseName} ${mode} run ${run}: wall ${String(record.timeWallS)}s ` +
            `action ${String(record.result.action ?? record.result.kind)}`,
        );
      }
    }
    writeEvidence(
      outDir,
      `${corpus.name}-runs`,
      scrub({ corpus: corpusPin(corpus), records }, roots),
    );
  }
  records = records.filter((record) => cases.includes(record.case));
  const oracles = [];
  for (const mode of modes) {
    oracles.push(await runOracles(home, corpus, mode, pin, { timeoutS, differential }));
    writeEvidence(outDir, `${corpus.name}-oracles`, scrub(oracles, roots));
  }
  const profiles = [
    runProfile(home, corpus, 'cold', { timeoutS, pin }),
    runProfile(home, corpus, 'signature', { timeoutS, pin }),
  ];
  writeEvidence(
    outDir,
    `${corpus.name}-profiles`,
    scrub({ corpus: corpusPin(corpus), profiles }, roots),
  );
  return { records, oracles, profiles };
}

/**
 * The cases a previous run finished, read from the per-corpus evidence file: every record of the
 * case for this corpus, `runs` × `modes`, and none failed. Anything less is measured again.
 */
function finishedCases(outDir, corpus, cases, runs, modes) {
  const file = join(outDir, `${corpus.name}-runs.json`);
  if (!existsSync(file)) return new Map();
  let previous;
  try {
    previous = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return new Map();
  }
  if (!Array.isArray(previous.records)) return new Map();
  const kept = new Map();
  for (const caseName of cases) {
    const records = previous.records.filter((record) => record.case === caseName);
    const expected = runs * modes.length;
    if (records.length !== expected || records.some((record) => record.exit !== 0)) continue;
    kept.set(caseName, records);
  }
  return kept;
}

export function corpusPin(corpus) {
  return {
    name: corpus.name,
    kind: corpus.kind,
    census: corpus.census,
    target: corpus.target,
    stock: {
      version: corpus.stock.version,
      sha256: corpus.stock.sha256,
      linked: corpus.stock.linked,
    },
  };
}
