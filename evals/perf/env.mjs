// Shared by the performance harnesses (docs/briefs/PERF-README.md): what a run is read against,
// summary statistics and raw evidence. Node built-ins only; nothing here starts the engine.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, homedir, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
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

/** Replaces the home directory in text with `~`, so evidence never carries a personal path. */
export function redact(text, home = homedir()) {
  return text.replaceAll(home, '~');
}

/** Writes `<name>.json` under `dir` (created when missing) and returns the path. */
export function writeEvidence(dir, name, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  return file;
}
