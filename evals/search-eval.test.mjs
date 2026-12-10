import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { cases } from './search-eval-cases.mjs';
import { candidateRecall, firstByteDiff, main, mrr, ndcg, recallAtK } from './search-eval.mjs';

const expected = [
  { key: 'a', grade: 3 },
  { key: 'b', grade: 2 },
];

it('Recall@k counts the expected keys inside the top k', () => {
  assert.equal(recallAtK(['x', 'a', 'y', 'b'], expected, 2), 0.5);
  assert.equal(recallAtK(['x', 'a', 'y', 'b'], expected, 4), 1);
  assert.equal(recallAtK([], expected, 8), 0);
});

it('MRR is the reciprocal rank of the first expected hit', () => {
  assert.equal(mrr(['x', 'y', 'b', 'a'], expected), 1 / 3);
  assert.equal(mrr(['a'], expected), 1);
  assert.equal(mrr(['x'], expected), 0);
});

it('nDCG@k divides graded gain by the ideal order', () => {
  // DCG = 2/log2(2) + 3/log2(3); ideal = 3/log2(2) + 2/log2(3).
  const dcg = 2 + 3 / Math.log2(3);
  const ideal = 3 + 2 / Math.log2(3);
  assert.ok(Math.abs(ndcg(['b', 'a'], expected, 2) - dcg / ideal) < 1e-12);
  assert.equal(ndcg(['a', 'b'], expected, 2), 1);
  assert.equal(ndcg(['x', 'y'], expected, 2), 0);
});

it('candidate recall is the share of expected keys in the candidate set', () => {
  assert.equal(candidateRecall(new Set(['a', 'z']), expected), 0.5);
  assert.equal(candidateRecall(new Set(), expected), 0);
});

it('firstByteDiff names the first case whose bytes differ', () => {
  const run = [
    { id: 'one', bytes: '{"hits":[1]}' },
    { id: 'two', bytes: '{"hits":[2]}' },
  ];
  assert.equal(
    firstByteDiff(
      run,
      run.map((entry) => ({ ...entry })),
    ),
    null,
  );
  assert.match(firstByteDiff(run, [run[0], { id: 'two', bytes: '{"hits":[3]}' }]), /two/);
  assert.match(firstByteDiff(run, [run[0]]), /two missing/);
});

it('every case has a unique id, a known label and the fixed split rule', () => {
  const labels = new Set(['exact', 'behavioral', 'ambiguous', 'cross-package', 'graph']);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  const seen = new Map();
  for (const c of cases) {
    assert.ok(labels.has(c.label), c.id);
    assert.ok(c.expected.length > 0, c.id);
    const index = seen.get(`${c.corpus}/${c.label}`) ?? 0;
    seen.set(`${c.corpus}/${c.label}`, index + 1);
    assert.equal(c.split, index % 3 === 2 ? 'holdout' : 'dev', c.id);
  }
});

it('runs end to end on the fixture corpus: deterministic, no absolute path in evidence', async () => {
  const out = mkdtempSync(join(tmpdir(), 'ksd-perf-06-test-'));
  try {
    await main(['--corpora', 'mono', '--out', out]);
    const [file] = readdirSync(out);
    const text = readFileSync(join(out, file), 'utf8');
    const record = JSON.parse(text);
    assert.equal(record.cases.length, cases.filter((c) => c.corpus === 'mono').length);
    assert.equal(record.determinism.repeatedRunsIdentical, true);
    assert.equal(record.determinism.coldVsIncrementalIdentical, true);
    assert.ok(record.cases.every((row) => row.error === undefined));
    assert.equal(text.includes(tmpdir()), false);
    assert.equal(text.includes(userInfo().homedir), false);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
