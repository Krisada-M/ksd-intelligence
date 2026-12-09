// Shared by the performance harnesses (docs/briefs/PERF-README.md): an isolated engine runtime,
// what a run is read against, summary statistics and raw evidence. Node built-ins only.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Root of the checkout whose `dist/` the harnesses run. */
export const engineRoot = fileURLToPath(new URL('../..', import.meta.url));

// The account's home from the password database: `homedir()` follows `$HOME`, which a harness
// sets to its private home, and would then let the guard below pass on the real one.
const accountHome = userInfo().homedir;

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

/**
 * Installs the pinned TypeScript runtime and the analysis compiler under `home`, offline, from
 * the `typescript` package installed next to `dist/`. The engine is then run with `HOME=home`,
 * so a measurement never depends on, or changes, the user's own runtime.
 */
export async function provisionRuntime(home) {
  if (resolve(home) === resolve(accountHome)) {
    throw new Error('provisionRuntime needs a private home; it replaces the runtime under it');
  }
  const install = join(home, 'install');
  mkdirSync(install, { recursive: true, mode: 0o700 });
  const require = createRequire(join(engineRoot, 'package.json'));
  execFileSync(
    'npm',
    [
      'pack',
      dirname(dirname(require.resolve('typescript'))),
      '--pack-destination',
      install,
      '--silent',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const [tarball] = readdirSync(install).filter((name) => name.endsWith('.tgz'));
  const engine = await import(
    pathToFileURL(join(engineRoot, 'dist/core/engine/typescript.js')).href
  );
  const check = await engine.setupTypescriptRuntime({
    version: engine.pinnedTypescriptVersion(),
    cacheHome: home,
    spec: join(install, tarball),
    installer: 'npm',
    env: {
      ...process.env,
      npm_config_offline: 'true',
      npm_config_cache: join(install, 'npm-cache'),
    },
  });
  if (!check.ok) return check;
  return {
    ok: true,
    version: check.runtime.version,
    sha256: check.sha256,
    analysisCompiler: basename(engine.analysisCompilerPath(check)),
  };
}

/**
 * Commit, branch and dirty state of a checkout; null outside a Git repository, so a
 * directory without Git is pinned as unknown instead of failing the run.
 */
export function pinGit(dir) {
  try {
    return {
      commit: git(dir, 'rev-parse', 'HEAD'),
      branch: git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'),
      dirty: git(dir, 'status', '--porcelain') !== '',
    };
  } catch {
    return null;
  }
}

/**
 * What every measurement is read against. Paths are never recorded: evidence carries
 * corpus names and commits only (AGENTS.md: no personal paths).
 */
export function pinEnvironment({ engine, corpora = [] }) {
  const processors = cpus();
  return {
    engine: pinGit(engine),
    node: process.version,
    platform: {
      os: platform(),
      arch: arch(),
      release: release(),
      cpu: processors[0]?.model ?? null,
      logicalCpus: processors.length,
      memoryBytes: totalmem(),
    },
    corpora: corpora.map(({ name, path }) => {
      const pinned = pinGit(path);
      return { name, commit: pinned?.commit ?? null, dirty: pinned?.dirty ?? null };
    }),
  };
}

/** Median, range and nearest-rank p95 of numeric samples; null when there are none. */
export function summary(samples) {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const upper = Math.floor(sorted.length / 2);
  return {
    n: sorted.length,
    median: sorted.length % 2 === 1 ? sorted[upper] : (sorted[upper - 1] + sorted[upper]) / 2,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p95: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)],
  };
}

/** One-, five- and fifteen-minute load average, or null where the OS does not expose it. */
export function hostLoad() {
  const sources = [
    () => readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3),
    () => execFileSync('sysctl', ['-n', 'vm.loadavg'], { encoding: 'utf8' }).match(/[\d.]+/g),
  ];
  for (const source of sources) {
    try {
      const load = source().map(Number);
      if (load.length === 3 && load.every(Number.isFinite)) return load;
    } catch {
      // Try the next source.
    }
  }
  return null;
}

/** Replaces the account's home directory in text with `~`: evidence carries no personal path. */
export function redact(text, home = accountHome) {
  return text.replaceAll(home, '~');
}

/** Writes `<name>.json` under `dir` (created when missing) and returns the path. */
export function writeEvidence(dir, name, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  return file;
}
