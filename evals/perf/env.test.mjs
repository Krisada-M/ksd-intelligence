import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import {
  hostLoad,
  pinEnvironment,
  pinGit,
  provisionRuntime,
  redact,
  summary,
  writeEvidence,
} from './env.mjs';

function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'ei-perf-env-'));
  const git = (...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'fixture');
  return { dir, edit: () => writeFileSync(join(dir, 'a.txt'), 'b\n') };
}

it('summary gives the median, the range and the nearest-rank p95', () => {
  assert.equal(summary([]), null);
  assert.deepEqual(summary([3, 1, 2]), { n: 3, median: 2, min: 1, max: 3, p95: 3 });
  assert.deepEqual(summary([4, 1, 3, 2]), { n: 4, median: 2.5, min: 1, max: 4, p95: 4 });
  const twenty = Array.from({ length: 19 }, (_, i) => i + 1).concat(100);
  assert.equal(summary(twenty).p95, 19);
});

it('hostLoad gives three finite numbers or nothing', () => {
  const load = hostLoad();
  assert.ok(load === null || (load.length === 3 && load.every((value) => value >= 0)));
});

it('pinGit and pinEnvironment record commits and dirty state, never paths', () => {
  const repo = repository();
  try {
    const clean = pinGit(repo.dir);
    assert.match(clean.commit, /^[0-9a-f]{40}$/);
    assert.equal(clean.dirty, false);
    repo.edit();
    const env = pinEnvironment({
      engine: repo.dir,
      corpora: [
        { name: 'fixture', path: repo.dir },
        { name: 'generated', path: tmpdir() },
      ],
    });
    assert.equal(env.engine.dirty, true);
    assert.deepEqual(env.corpora, [
      { name: 'fixture', commit: clean.commit, dirty: true },
      { name: 'generated', commit: null, dirty: null },
    ]);
    assert.equal(JSON.stringify(env).includes(repo.dir), false);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

it('provisionRuntime installs the pinned runtime offline, and never under the real home', async () => {
  const accountHome = userInfo().homedir;
  await assert.rejects(provisionRuntime(accountHome), /private home/);
  // A harness runs with HOME set to its private home; the guard must still know the real one.
  const saved = process.env.HOME;
  process.env.HOME = tmpdir();
  try {
    await assert.rejects(provisionRuntime(accountHome), /private home/);
  } finally {
    process.env.HOME = saved;
  }
  const scratch = mkdtempSync(join(tmpdir(), 'ei-perf-env-'));
  const home = join(scratch, 'home');
  try {
    const result = await provisionRuntime(home);
    assert.equal(result.ok, true);
    const lib = join(
      home,
      '.cache/ksd-intelligence/runtime',
      `typescript-${result.version}/node_modules/typescript/lib`,
    );
    assert.ok(existsSync(join(lib, result.analysisCompiler)));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it('writeEvidence writes JSON without the home directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ei-perf-env-'));
  try {
    const file = writeEvidence(dir, 'run', { root: redact(join(dir, 'corpus'), dir) });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { root: '~/corpus' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
