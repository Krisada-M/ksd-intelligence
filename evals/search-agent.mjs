// PERF-06 agent tasks (docs/briefs/PERF-06-search-eval.md, Round 2): find-the-code prompts that
// never name the symbol, on synthetic fixtures (no private source reaches a model), scored from
// the OMP JSON transcript: success, tokens, file reads, tool calls and wall time.
//
// A sibling of evals/run.mjs; the ten cases there and their grader are untouched. The model run
// is owner-side: it needs an authorized eval home (docs/release-checklist.md §1).
//
//   EI_EVAL_HOME=<authorized eval home> EI_EVAL_MODEL=<model> node evals/search-agent.mjs
//   node evals/search-agent.mjs --regrade <transcript dir>   (re-score saved transcripts, no model)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pinEnvironment, summary, writeEvidence } from './perf/env.mjs';

const built = fileURLToPath(new URL('../dist/adapters/omp/extension.js', import.meta.url));

// Each fixture hides one target among decoys whose names share words with the prompt, so a
// grep for the prompt's words alone does not single it out.
export const tasks = [
  {
    id: 'refund-window',
    prompt: 'Where is the rule that decides whether an order can still be refunded?',
    target: { file: 'src/orders/policy.ts', symbol: 'isWithinReturnPeriod' },
    files: {
      'src/orders/policy.ts':
        'export function isWithinReturnPeriod(placedAt: Date, now: Date): boolean {\n  return now.getTime() - placedAt.getTime() <= 30 * 86_400_000;\n}\n',
      'src/orders/refund.ts':
        "import { isWithinReturnPeriod } from './policy.ts';\nexport function refundOrder(placedAt: Date): string {\n  return isWithinReturnPeriod(placedAt, new Date()) ? 'refunded' : 'rejected';\n}\n",
      'src/orders/format.ts':
        'export function formatOrderDate(date: Date): string {\n  return date.toISOString().slice(0, 10);\n}\n',
    },
  },
  {
    id: 'retry-backoff',
    prompt: 'Find the code that computes how long to wait before retrying a failed webhook.',
    target: { file: 'src/hooks/delay.ts', symbol: 'nextAttemptDelayMs' },
    files: {
      'src/hooks/delay.ts':
        'export function nextAttemptDelayMs(attempt: number): number {\n  return Math.min(60_000, 500 * 2 ** attempt);\n}\n',
      'src/hooks/send.ts':
        "import { nextAttemptDelayMs } from './delay.ts';\nexport async function deliver(attempt: number): Promise<number> {\n  return nextAttemptDelayMs(attempt);\n}\n",
      'src/hooks/log.ts':
        'export function logWebhookFailure(id: string): string {\n  return `webhook ${id} failed`;\n}\n',
    },
  },
  {
    id: 'slug-collision',
    prompt: 'Which function makes a URL-safe identifier unique when one is already taken?',
    target: { file: 'src/text/handles.ts', symbol: 'dedupeHandle' },
    files: {
      'src/text/handles.ts':
        'export function dedupeHandle(base: string, taken: ReadonlySet<string>): string {\n  let n = 1;\n  let handle = base;\n  while (taken.has(handle)) handle = `${base}-${++n}`;\n  return handle;\n}\n',
      'src/text/clean.ts':
        "export function toHandle(text: string): string {\n  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-');\n}\n",
      'src/text/url.ts':
        'export function joinUrl(base: string, path: string): string {\n  return `${base}/${path}`;\n}\n',
    },
  },
];

function git(cwd, args) {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/** A disposable Git repository holding the task's files, committed. */
export function fixture(scratch, task) {
  const cwd = join(scratch, task.id);
  mkdirSync(cwd, { recursive: true });
  const config = {
    'package.json': { name: 'search-agent-fixture', type: 'module' },
    'tsconfig.json': {
      compilerOptions: { strict: true, allowImportingTsExtensions: true, noEmit: true },
      include: ['src/**/*'],
    },
    'ei.config.json': { impact: { include: ['src/**'] }, search: { enabled: true } },
  };
  for (const [name, json] of Object.entries(config)) {
    writeFileSync(join(cwd, name), JSON.stringify(json));
  }
  for (const [path, text] of Object.entries(task.files)) {
    mkdirSync(join(cwd, path, '..'), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  git(cwd, ['init', '-q', '-b', 'main']);
  git(cwd, ['add', '.']);
  git(cwd, [
    '-c',
    'user.name=Eval',
    '-c',
    'user.email=eval@example.invalid',
    'commit',
    '-qm',
    'fixture',
  ]);
  return cwd;
}

/** One JSON event per transcript line; other lines (banners, progress) are skipped. */
export function parseTranscript(stdout) {
  return stdout.split('\n').flatMap((line) => {
    if (!line.startsWith('{')) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

/**
 * Score one transcript. Success: the final answer names the target symbol and its file. Tokens
 * sum `usage` of every assistant message (pi-catalog `Usage`); calls and reads count completed
 * tool executions; wall time spans the first and last event timestamps when present.
 */
export function score(task, events) {
  const ended = events.filter((event) => event.type === 'tool_execution_end');
  const calls = {};
  for (const event of ended) calls[event.toolName] = (calls[event.toolName] ?? 0) + 1;
  const assistant = events.filter(
    (event) => event.type === 'message_end' && event.message?.role === 'assistant',
  );
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  for (const event of assistant) {
    const usage = event.message.usage ?? {};
    tokens.input += usage.input ?? 0;
    tokens.output += usage.output ?? 0;
    tokens.cacheRead += usage.cacheRead ?? 0;
    tokens.cacheWrite += usage.cacheWrite ?? 0;
    tokens.total += usage.totalTokens ?? 0;
  }
  const final = assistant.findLast((event) =>
    event.message.content?.some((part) => part.type === 'text'),
  );
  const answer = (final?.message.content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  const stamps = events.map((event) => event.timestamp).filter((t) => typeof t === 'number');
  return {
    id: task.id,
    success: answer.includes(task.target.symbol) && answer.includes(task.target.file),
    usedSearch: (calls.ei_search ?? 0) > 0,
    toolCalls: ended.length,
    fileReads: calls.read ?? 0,
    calls,
    tokens,
    wallMs: stamps.length < 2 ? null : Math.max(...stamps) - Math.min(...stamps),
  };
}

/** Totals over the scored tasks: success rate and the median of each cost. */
export function aggregate(rows) {
  const pick = (f) => summary(rows.map(f).filter((v) => typeof v === 'number'));
  return {
    tasks: rows.length,
    successRate: rows.length === 0 ? null : rows.filter((r) => r.success).length / rows.length,
    searchRate: rows.length === 0 ? null : rows.filter((r) => r.usedSearch).length / rows.length,
    toolCalls: pick((r) => r.toolCalls),
    fileReads: pick((r) => r.fileReads),
    totalTokens: pick((r) => r.tokens.total),
    wallMs: pick((r) => r.wallMs),
  };
}

function runModel(task, cwd, model, home) {
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_STATE_HOME: join(home, '.local/state'),
    OMP_PROFILE: '',
    PI_CODING_AGENT_DIR: join(home, '.omp/agent'),
    EI_DISABLED: '',
  };
  const started = Date.now();
  const run = spawnSync(
    'omp',
    [
      '-p',
      '--model',
      model,
      '--thinking',
      'low',
      '-e',
      built,
      '--mode',
      'json',
      '--no-extensions',
      '--no-context-files',
      '--no-session',
      '--no-skills',
      '--no-lsp',
      '--no-judge',
      '--no-spotlight',
      '--approval-mode',
      'write',
      '--max-time',
      '60',
      '--tools',
      'read,grep,ei_search,ei_impact,ei_status',
      `${task.prompt}\nAnswer with the function name and its file path. Do not edit anything.`,
    ],
    { cwd, env, encoding: 'utf8', timeout: 75_000, maxBuffer: 8 * 1024 * 1024 },
  );
  return { stdout: run.stdout ?? '', status: run.status, wallMs: Date.now() - started };
}

export async function main(argv = process.argv.slice(2)) {
  const regrade = argv[0] === '--regrade' ? argv[1] : null;
  const scratch = regrade ?? mkdtempSync(join(tmpdir(), 'ksd-search-agent-'));
  const rows = [];
  if (regrade === null) {
    const home = process.env.EI_EVAL_HOME;
    const model = process.env.EI_EVAL_MODEL;
    if (home === undefined || model === undefined) {
      throw new Error(
        'set EI_EVAL_HOME (an authorized eval home, docs/release-checklist.md §1) and EI_EVAL_MODEL',
      );
    }
    for (const task of tasks) {
      const cwd = fixture(scratch, task);
      const run = runModel(task, cwd, model, realpathSync(home));
      writeFileSync(join(scratch, `${task.id}.jsonl`), run.stdout, { mode: 0o600 });
      const row = score(task, parseTranscript(run.stdout));
      rows.push({ ...row, wallMs: row.wallMs ?? run.wallMs, ompExit: run.status });
    }
  } else {
    for (const task of tasks) {
      const events = parseTranscript(readFileSync(join(regrade, `${task.id}.jsonl`), 'utf8'));
      rows.push(score(task, events));
    }
  }
  const record = {
    kind: 'perf-06-search-agent',
    date: new Date().toISOString(),
    model: process.env.EI_EVAL_MODEL ?? null,
    environment: pinEnvironment({ engine: fileURLToPath(new URL('..', import.meta.url)) }),
    rows,
    aggregate: aggregate(rows),
  };
  const out = process.env.EI_EVAL_OUT ?? join(scratch, 'evidence');
  const file = writeEvidence(out, 'search-agent', record);
  for (const row of rows) {
    console.log(
      `${row.success ? 'PASS' : 'FAIL'} ${row.id} · calls ${row.toolCalls} · reads ${row.fileReads} · tokens ${row.tokens.total} · search ${row.usedSearch ? 'yes' : 'no'}`,
    );
  }
  console.log(`transcripts ${scratch} · record ${file}`);
}

const invoked =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
