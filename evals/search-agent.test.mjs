import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { aggregate, fixture, main, parseTranscript, score, tasks } from './search-agent.mjs';

// The event shapes of an OMP `--mode json` transcript (see evals/run.test.mjs), one task solved
// through ei_search and one that answered wrongly after two reads.
function transcript(task, { right }) {
  const usage = (total) => ({
    input: total - 10,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: total,
  });
  const events = [
    { type: 'tool_execution_start', toolName: right ? 'ei_search' : 'read', toolCallId: '1' },
    { type: 'tool_execution_end', toolName: right ? 'ei_search' : 'read', toolCallId: '1' },
    { type: 'message_end', message: { role: 'assistant', content: [], usage: usage(100) } },
    { type: 'tool_execution_end', toolName: 'read', toolCallId: '2' },
    {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: right ? `${task.target.symbol} in ${task.target.file}` : 'It is in src/other.ts.',
          },
        ],
        usage: usage(250),
      },
    },
  ];
  return `banner line\n${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
}

it('scores success, calls, reads and tokens from a transcript', () => {
  const [task] = tasks;
  const good = score(task, parseTranscript(transcript(task, { right: true })));
  assert.equal(good.success, true);
  assert.equal(good.usedSearch, true);
  assert.equal(good.toolCalls, 2);
  assert.equal(good.fileReads, 1);
  assert.equal(good.tokens.total, 350);
  const bad = score(task, parseTranscript(transcript(task, { right: false })));
  assert.equal(bad.success, false);
  assert.equal(bad.fileReads, 2);
  const totals = aggregate([good, bad]);
  assert.equal(totals.successRate, 0.5);
  assert.equal(totals.searchRate, 0.5);
});

it('every fixture builds clean and declares its target without naming it in the prompt', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ksd-search-agent-test-'));
  try {
    for (const task of tasks) {
      const cwd = fixture(scratch, task);
      const declared = readFileSync(join(cwd, task.target.file), 'utf8');
      assert.match(declared, new RegExp(`export function ${task.target.symbol}\\b`), task.id);
      assert.equal(task.prompt.includes(task.target.symbol), false, `${task.id} names its target`);
      const status = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
      assert.equal(status, '', task.id);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it('--regrade re-scores saved transcripts without a model', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ksd-search-agent-test-'));
  const saved = process.env.EI_EVAL_OUT;
  process.env.EI_EVAL_OUT = join(scratch, 'evidence');
  try {
    for (const task of tasks) {
      writeFileSync(join(scratch, `${task.id}.jsonl`), transcript(task, { right: true }));
    }
    await main(['--regrade', scratch]);
    const record = JSON.parse(readFileSync(join(scratch, 'evidence/search-agent.json'), 'utf8'));
    assert.equal(record.aggregate.successRate, 1);
    assert.equal(record.rows.length, tasks.length);
  } finally {
    if (saved === undefined) delete process.env.EI_EVAL_OUT;
    else process.env.EI_EVAL_OUT = saved;
    rmSync(scratch, { recursive: true, force: true });
  }
});
