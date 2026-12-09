// One index build in this process, for `node --cpu-prof` (bench.mjs runProfile). The CLI runs the
// build in an engine child that is retired and killed before it can write its own profile, so a
// profile of the CLI is a profile of an idle parent. This runs the same Indexer on the same
// compiler in the profiled process itself.
//
//   node --cpu-prof evals/perf/profile-index.mjs <home> <root> <compiler path> [--full]
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { engineRoot } from './env.mjs';

const [home, root, compilerPath, ...flags] = process.argv.slice(2);
const load = async (path) => import(pathToFileURL(join(engineRoot, 'dist', path)).href);
const { Indexer } = await load('core/indexing/indexer.js');
const { loadWorkspace } = await load('core/engine/workspace.js');
const loaded = await import(pathToFileURL(compilerPath).href);
const workspace = await loadWorkspace(root, home);
const report = await new Indexer(loaded.default ?? loaded, root, workspace.cacheDir).index({
  impact: workspace.config.impact,
  full: flags.includes('--full'),
  freshness: 'hash',
  recordHistory: false,
});
process.stdout.write(`${JSON.stringify(report)}\n`);
