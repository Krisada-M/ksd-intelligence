import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { main, parseArgs, tabulate } from './run.mjs';

it('parseArgs rejects unknown corpora, cases and run counts', () => {
  assert.throws(() => parseArgs(['--corpora', 'nope']), /unknown corpus/);
  assert.throws(() => parseArgs(['--cases', 'nope']), /unknown case/);
  assert.throws(() => parseArgs(['--runs', '0']), /runs/);
  const opts = parseArgs(['--source', 'corpus-b=/x=y', '--small', '--resume']);
  assert.equal(opts.sources['corpus-b'], '/x=y');
  assert.equal(opts.small, true);
  assert.equal(opts.resume, true);
});

it('tabulate summarises successful runs and counts failures per case and mode', () => {
  const record = (mode, exit, wall) => ({
    case: 'body',
    mode,
    exit,
    timeWallS: wall,
    peakRssKb: 2048,
    result: {
      action: 'update',
      resolvedFiles: 3,
      reResolvedFiles: 2,
      phases: { resolve: 5 },
      problems: [],
    },
  });
  const rows = tabulate([
    record('patched', 0, 1),
    record('patched', 0, 3),
    record('patched', 1, 99),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].failed, 1);
  assert.equal(rows[0].wallS.median, 2);
  assert.equal(rows[0].peakRssMiB.median, 2);
  assert.equal(rows[0].reResolvedFiles.median, 2);
});

// The stock compiler takes about 50 s per build on the forms fixture (the stall #47 fixed), so
// the run over both compilers is opt-in: EI_PERF_FULL=1 node --test evals/perf/bench.test.mjs
// (about 17 minutes). The default test still runs the whole pipeline on both copies.
const full = process.env.EI_PERF_FULL === '1';

it('runs every case and oracle end to end on the small forms fixture, leaving no path', async () => {
  const out = mkdtempSync(join(tmpdir(), 'ksd-perf-01-test-'));
  try {
    const summary = await main([
      '--corpora',
      'forms',
      '--small',
      '--runs',
      '1',
      '--differential',
      '20',
      ...(full ? [] : ['--cases', 'nodrift,delete']),
      '--out',
      out,
    ]);
    const forms = summary.corpora.forms;
    assert.notEqual(forms.target, null);
    // Every case ran for both compilers and none failed.
    assert.equal(forms.table.length, full ? 16 : 4);
    assert.ok(
      forms.table.every((row) => row.failed === 0),
      JSON.stringify(forms.table),
    );
    for (const oracle of forms.oracles) {
      assert.equal(oracle.deepExit, 0, oracle.mode);
      assert.equal(oracle.differences, 0, oracle.mode);
      assert.equal(oracle.misses, 0, oracle.mode);
      assert.equal(oracle.templateEqual, true, oracle.mode);
    }
    // An idle parent profile has no compiler time; the build itself must be what was profiled.
    const cold = forms.profiles.find((profile) => profile.case === 'cold');
    assert.ok(cold.bucketsS.compiler > 0, JSON.stringify(cold.bucketsS));
    assert.ok(cold.bucketsS.compiler > (cold.bucketsS.node ?? 0), JSON.stringify(cold.bucketsS));
    for (const file of readdirSync(out)) {
      const text = readFileSync(join(out, file), 'utf8');
      assert.equal(text.includes(tmpdir()), false, file);
      assert.equal(text.includes(userInfo().homedir), false, file);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
