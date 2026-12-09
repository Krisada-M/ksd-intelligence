import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type ts from 'typescript';
import {
  analysisCompilerPath,
  pinnedTypescriptVersion,
  setupTypescriptRuntime,
} from '../../src/core/engine/typescript.js';
import { Indexer } from '../../src/core/indexing/indexer.js';
import { defaultConfig } from '../../src/core/kernel/config.js';

it('indexes a nested form field path within the checker budget', async () => {
  const generator = fileURLToPath(
    new URL('../../../tests/fixtures/resolve-perf/generate.mjs', import.meta.url),
  );
  const root = execFileSync(process.execPath, [generator, '--small'], { encoding: 'utf8' }).trim();
  const cache = mkdtempSync(join(tmpdir(), 'ei-resolve-cache-'));
  try {
    const require = createRequire(import.meta.url);
    const pkg = dirname(dirname(require.resolve('typescript')));
    const tarball = execFileSync('npm', ['pack', pkg, '--silent'], {
      cwd: cache,
      encoding: 'utf8',
    });
    const checked = await setupTypescriptRuntime({
      version: pinnedTypescriptVersion(),
      cacheHome: cache,
      spec: join(cache, tarball.trim()),
      installer: 'npm',
      env: { ...process.env, npm_config_offline: 'true', npm_config_cache: join(cache, 'npm') },
    });
    assert.ok(checked.ok, JSON.stringify(checked));
    const compiler: typeof ts = require(analysisCompilerPath(checked));
    const result = await new Indexer(compiler, root, join(cache, 'index')).index({
      full: true,
      impact: defaultConfig({ include: ['src/**'] }).impact,
    });
    assert.equal(result.action, 'cold');
    assert.equal(result.resolvedFiles, 6);
    assert.ok(result.counts.edges > 0);
    const peakMiB = process.resourceUsage().maxRSS / 1024;
    assert.ok(peakMiB < 640, `child peak RSS: ${peakMiB.toFixed(1)} MiB (budget 640)`);
    assert.ok(result.phases.resolve < 6000, `resolve: ${result.phases.resolve} ms (budget 6000)`);
  } finally {
    rmSync(cache, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
