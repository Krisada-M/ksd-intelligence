import { chmod, mkdir } from 'node:fs/promises';
import { isRecord } from '../kernel/guards.js';
import { createEngineHost } from './host.js';
import { acquireBuildLock } from './lock.js';
import { chooseRuntime, memoryLimitMb } from './runtime.js';
import { analysisCompilerPath, pinnedTypescriptVersion, resolveTypescript } from './typescript.js';
import type { BuildProgress } from '../indexing/ui-progress.js';
import type { Workspace } from './workspace.js';

/** Owner commands are long (a cold oh-my-pi build is minutes) but never unbounded. */
const OWNER_COMMAND_MS = 60 * 60_000;
export type EngineOutcome =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; code: 'degraded' | 'busy' | 'index-failed'; message: string; fix: string };

export interface BuildOptions {
  cacheHome?: string;
  /** Child environment; defaults to this process's environment. */
  env?: NodeJS.ProcessEnv;
  onProgress?: (message: string, data: unknown) => void;
  onHudProgress?: (event: BuildProgress) => void;
  /** Time limit of the engine request; default 1 h. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Runs one engine op for the repository with the pinned TypeScript verified and its build lock
 * held. Only the lock holder starts a child (D35); the child is stopped afterwards.
 */
async function runLocked(
  workspace: Workspace,
  op: 'index' | 'doctor',
  args: Record<string, unknown>,
  options: BuildOptions,
): Promise<EngineOutcome> {
  if (options.signal?.aborted) {
    return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
  }
  const typescript = await resolveTypescript({
    version: pinnedTypescriptVersion(),
    cacheHome: options.cacheHome,
    repoRoot: workspace.root,
    useWorkspaceTypescript: workspace.config.impact.useWorkspaceTypescript,
  });
  if (!typescript.ok) {
    return { ok: false, code: 'degraded', message: typescript.reason, fix: typescript.fix };
  }
  if (options.signal?.aborted) {
    return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
  }

  await mkdir(workspace.cacheDir, { recursive: true, mode: 0o700 });
  await chmod(workspace.cacheDir, 0o700);
  const lock = acquireBuildLock(workspace.cacheDir);
  if (!lock.ok) {
    const holder = lock.holder;
    return {
      ok: false,
      code: 'busy',
      message: holder
        ? `index build in progress (pid ${holder.pid} since ${holder.startedAt})`
        : 'index build lock is held by another session',
      fix: 'wait for it to publish, then run: ei status',
    };
  }

  const runtime = await chooseRuntime(options.env);
  if (options.signal?.aborted) {
    lock.release();
    return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
  }
  const host = createEngineHost({
    runtime,
    memoryLimitMb: memoryLimitMb(workspace.config.impact.maxMemoryMb),
    env: options.env,
  });
  const onAbort = (): void => {
    void host.stop();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  try {
    const reply = await host.request(
      op,
      {
        ...args,
        root: workspace.root,
        cacheDir: workspace.cacheDir,
        typescriptPath: analysisCompilerPath(typescript),
        ...(op === 'doctor' ? { referenceTypescriptPath: typescript.runtime.path } : {}),
        ...(options.onHudProgress === undefined ? {} : { hudProgress: true }),
      },
      {
        onProgress:
          options.onHudProgress === undefined
            ? options.onProgress
            : (message, data) => {
                if (
                  message === '__hud_progress__' &&
                  isRecord(data) &&
                  isRecord(data.hudProgress)
                ) {
                  const event = data.hudProgress;
                  if (typeof event.phase === 'string') {
                    try {
                      options.onHudProgress?.({
                        phase: event.phase,
                        ...(typeof event.done === 'number' ? { done: event.done } : {}),
                        ...(typeof event.total === 'number' ? { total: event.total } : {}),
                        ...(typeof event.file === 'string' ? { file: event.file } : {}),
                        ...(event.kind === 'cold' || event.kind === 'update'
                          ? { kind: event.kind }
                          : {}),
                        ...(typeof event.reason === 'string' ? { reason: event.reason } : {}),
                      });
                    } catch {
                      // Presentation cannot change the build outcome.
                    }
                  }
                  return;
                }
                options.onProgress?.(message, data);
              },
        timeoutMs: options.timeoutMs ?? OWNER_COMMAND_MS,
      },
    );
    if (options.signal?.aborted) {
      return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
    }
    if (reply.ok && isRecord(reply.value)) return { ok: true, value: reply.value };
    if (reply.ok) {
      return { ok: false, code: 'index-failed', message: 'engine reply is not an object', fix: '' };
    }
    const fix =
      reply.reason === 'memory-limit'
        ? 'narrow impact.include or raise impact.maxMemoryMb, then run: ei index'
        : reply.reason === 'timeout'
          ? `the engine hung or is far slower than expected; retry ei ${op}`
          : `retry once: ei ${op}`;
    return { ok: false, code: 'index-failed', message: reply.message, fix };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await host.stop();
    lock.release();
  }
}

/** `ei index [--full]`: an update from the published index, or a cold build. */
export function buildIndex(
  workspace: Workspace,
  options: BuildOptions & { full?: boolean } = {},
): Promise<EngineOutcome> {
  return runLocked(workspace, 'index', { full: options.full === true, freshness: 'hash' }, options);
}

/** `ei doctor --deep [--differential N]`: cold rebuild into a temp database, diffed. */
export function doctorDeep(
  workspace: Workspace,
  options: BuildOptions & { differential?: number } = {},
): Promise<EngineOutcome> {
  return runLocked(workspace, 'doctor', { differential: options.differential ?? 0 }, options);
}

export interface ChangesDiffFileInput {
  path: string;
  status: 'A' | 'M' | 'D' | 'R';
  oldPath?: string;
  baseText?: string;
  workText?: string;
}

export async function runChangesDiff(
  workspace: Workspace,
  files: readonly ChangesDiffFileInput[],
  options: BuildOptions = {},
): Promise<EngineOutcome> {
  if (options.signal?.aborted) {
    return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
  }
  const typescript = await resolveTypescript({
    version: pinnedTypescriptVersion(),
    cacheHome: options.cacheHome,
    repoRoot: workspace.root,
    useWorkspaceTypescript: workspace.config.impact.useWorkspaceTypescript,
  });
  if (!typescript.ok) {
    return { ok: false, code: 'degraded', message: typescript.reason, fix: typescript.fix };
  }
  const runtime = await chooseRuntime(options.env);
  if (options.signal?.aborted) {
    return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
  }
  const host = createEngineHost({
    runtime,
    memoryLimitMb: memoryLimitMb(workspace.config.impact.maxMemoryMb),
    env: options.env,
  });
  const onAbort = (): void => {
    void host.stop();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  try {
    const reply = await host.request(
      'changes-diff',
      {
        typescriptPath: typescript.runtime.path,
        files,
      },
      { onProgress: options.onProgress, timeoutMs: options.timeoutMs ?? 60_000 },
    );
    if (options.signal?.aborted) {
      return { ok: false, code: 'index-failed', message: 'Cancelled', fix: '' };
    }
    if (reply.ok && isRecord(reply.value)) return { ok: true, value: reply.value };
    if (reply.ok) {
      return { ok: false, code: 'index-failed', message: 'engine reply is not an object', fix: '' };
    }
    return {
      ok: false,
      code: 'index-failed',
      message: reply.message,
      fix: 'retry once: ei changes',
    };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await host.stop();
  }
}
