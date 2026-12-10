// PERF-06 labeled query sets (docs/briefs/PERF-06-search-eval.md, Round 1).
//
// Seeded from tests/golden/search-queries.md (read only) and the "Missing" entries of
// docs/dogfood-log.md; never copied. Corpora: `engine` is a disposable copy of this repository
// at the wave base, `corpus-b` a disposable copy of the second real TypeScript repository on the
// host (alias; the owner passes its path), `mono` the tests/fixtures/mono fixture, the third
// corpus because neither real corpus has a cross-package target.
//
// Every expected key was checked against the index before it was written here (`--verify`
// repeats the check). corpus-b targets come from its indexed scope only: its Deno functions
// under supabase/functions are outside the index (no tsconfig owns them), so a case there would
// measure the index scope, not the ranking.
//
// Labels: `exact` (the query is a declaration name), `behavioral` (words for what the code does,
// no symbol name), `ambiguous` (several plausible targets), `cross-package` (the target lives in
// another package than the caller that needs it), `graph` (the query names a declaration; the
// expected keys are its direct callers or callees from the compiler edges, tests excluded).
//
// Grades for nDCG: 3 = the target the query is about, 2 = a plausible alternative.
//
// Split rule, fixed before any rank was read: within each (corpus, label) group in the order
// written, every third case (index 2, 5, …) is `holdout`. Holdout cases are evaluated and never
// tuned on (PERF-07).

const groups = [
  // ---------- engine ----------
  ['engine', 'exact', 'deriveVerdict', ['src/core/kernel/verdict.ts#deriveVerdict']],
  ['engine', 'exact', 'acquireBuildLock', ['src/core/engine/lock.ts#acquireBuildLock']],
  ['engine', 'exact', 'parseProjectConfig', ['src/core/kernel/config.ts#parseProjectConfig']],
  ['engine', 'exact', 'matchGlob', ['src/core/kernel/glob.ts#matchGlob']],
  ['engine', 'exact', 'routeTask', ['src/workflow/router.ts#routeTask']],
  ['engine', 'exact', 'filesReferencingNames', ['src/storage/records.ts#filesReferencingNames']],

  [
    'engine',
    'behavioral',
    'record a tool call in the audit log',
    ['src/core/audit/log.ts#recordAudit'],
  ],
  ['engine', 'behavioral', 'acquire the build lock', ['src/core/engine/lock.ts#acquireBuildLock']],
  [
    'engine',
    'behavioral',
    'split identifier into words',
    ['src/core/search/segments.ts#splitIdentifier'],
  ],
  [
    'engine',
    'behavioral',
    'decide verdict from completeness and factors',
    ['src/core/kernel/verdict.ts#deriveVerdict'],
  ],
  ['engine', 'behavioral', 'match a path against a glob', ['src/core/kernel/glob.ts#matchGlob']],
  [
    'engine',
    'behavioral',
    'parse the project config file',
    ['src/core/kernel/config.ts#parseProjectConfig'],
  ],
  ['engine', 'behavioral', 'probe files for drift', ['src/core/workspace/probe.ts#probe']],
  [
    'engine',
    'behavioral',
    'find files that reference a name',
    ['src/storage/records.ts#filesReferencingNames'],
  ],
  [
    'engine',
    'behavioral',
    'check typescript runtime is installed',
    ['src/core/engine/typescript.ts#checkTypescriptRuntime'],
  ],
  [
    'engine',
    'behavioral',
    'sanitize text before storing audit',
    ['src/core/audit/log.ts#sanitizeAuditText'],
  ],
  [
    'engine',
    'behavioral',
    'quote a search term for full text',
    ['src/core/search/lexical.ts#quoteFtsLiteral'],
  ],
  [
    'engine',
    'behavioral',
    'compute extractor stamp hash',
    ['src/core/indexing/stamp.ts#extractorStamp'],
  ],
  [
    'engine',
    'behavioral',
    'list changed files from git',
    ['src/core/changes/git.ts#collectWorkingTreeChanges'],
  ],
  ['engine', 'behavioral', 'route a task to a skill', ['src/workflow/router.ts#routeTask']],
  [
    'engine',
    'behavioral',
    'publish the staged index atomically',
    ['src/storage/sqlite.ts#publishBuild'],
  ],
  [
    'engine',
    'behavioral',
    'verify index structural invariants',
    ['src/core/indexing/verify.ts#verifyIndex'],
  ],

  [
    'engine',
    'ambiguous',
    'render impact',
    [
      'src/core/impact/render.ts#renderImpact',
      'src/core/impact/render.ts#renderAnswer',
      'src/core/impact/render.ts#impactDetails',
    ],
  ],
  [
    'engine',
    'ambiguous',
    'risk zones',
    [
      'src/core/kernel/verdict.ts#matchedRiskZones',
      'src/core/kernel/verdict.ts#applyRiskZones',
      'src/core/kernel/config.ts#resolveRiskZones',
    ],
  ],
  [
    'engine',
    'ambiguous',
    'load skill',
    [
      'src/workflow/loader.ts#loadSkill',
      'src/workflow/loader.ts#loadPackSkill',
      'src/workflow/loader.ts#readSkill',
    ],
  ],
  [
    'engine',
    'ambiguous',
    'secret redaction',
    ['src/core/audit/log.ts#redactSecrets', 'src/core/audit/log.ts#isSecretEnvName'],
  ],
  [
    'engine',
    'ambiguous',
    'begin build or update',
    ['src/storage/sqlite.ts#beginBuild', 'src/storage/sqlite.ts#beginUpdate'],
  ],

  [
    'engine',
    'graph',
    'what calls deriveVerdict',
    [
      'src/core/changes/changes.ts#runChanges',
      'src/core/impact/query.ts#ImpactQuery.buildImpactWithMeta',
      'src/core/impact/render.ts#renderFileBlock',
      'src/core/kernel/verdict.ts#applyRiskZones',
    ],
  ],
  [
    'engine',
    'graph',
    'what calls matchGlob',
    [
      'src/core/engine/status.ts#includeWarningsOf',
      'src/core/impact/query.ts#ImpactQuery.isPublicEntryFile',
      'src/core/kernel/glob.ts#matchAny',
      'src/core/workspace/scan.ts#exclusionOf',
      'src/core/workspace/scan.ts#neverReadOf',
      'src/core/workspace/scan.ts#walkVisible',
    ],
  ],
  [
    'engine',
    'graph',
    'what does routeTask call',
    [
      'src/workflow/classify.ts#classifyTask',
      'src/workflow/packs.ts#packForSkillId',
      'src/workflow/router.ts#hasRequirementComplianceSignal',
      'src/workflow/router.ts#invalid',
      'src/workflow/router.ts#primarySkill',
      'src/workflow/types.ts#WorkflowError',
      'src/workflow/types.ts#isOneOf',
    ],
  ],
  ['engine', 'graph', 'what calls acquireBuildLock', ['src/core/engine/build.ts#runLocked']],

  // ---------- corpus-b (alias; symbol names and paths only) ----------
  ['corpus-b', 'exact', 'generateSlug', ['src/lib/utils/slug.ts#generateSlug']],
  ['corpus-b', 'exact', 'parsePagination', ['src/lib/utils/pagination.ts#parsePagination']],
  ['corpus-b', 'exact', 'syncPendingMutations', ['src/lib/offline/sync.ts#syncPendingMutations']],
  ['corpus-b', 'exact', 'insertWithUniqueSlug', ['src/lib/utils/slug.ts#insertWithUniqueSlug']],

  [
    'corpus-b',
    'behavioral',
    'format a relative date',
    ['src/lib/utils/format.ts#formatRelativeDate', 'src/lib/utils/format.ts#formatRelativeTime'],
  ],
  [
    'corpus-b',
    'behavioral',
    'rotate an agent key',
    ['src/lib/services/agent-keys.ts#rotateAgentKey', 'cli/src/lib/agent-keys.ts#rotateAgentKey'],
  ],
  [
    'corpus-b',
    'behavioral',
    'queue offline mutation',
    ['src/lib/offline/mutation-queue.ts#addMutation'],
  ],
  ['corpus-b', 'behavioral', 'run database migrations', ['cli/src/lib/migrate.ts#runMigrations']],
  [
    'corpus-b',
    'behavioral',
    'count pending offline mutations',
    ['src/lib/offline/mutation-queue.ts#getMutationCount'],
  ],
  [
    'corpus-b',
    'behavioral',
    'write config file atomically',
    ['cli/src/lib/claude-code.ts#atomicWriteJson'],
  ],

  ['corpus-b', 'ambiguous', 'hash secret', ['src/lib/services/agent-keys.ts#hashSecret']],
  [
    'corpus-b',
    'ambiguous',
    'a2a status',
    [
      'src/lib/types/a2a-status-map.ts#toA2AStatus',
      'src/lib/types/a2a-status-map.ts#fromA2AStatus',
    ],
  ],
  [
    'corpus-b',
    'ambiguous',
    'list agent keys',
    ['src/lib/services/agent-keys.ts#listAgentKeys', 'cli/src/lib/agent-keys.ts#listAgentKeys'],
  ],

  [
    'corpus-b',
    'graph',
    'what calls formatRelativeDate',
    ['src/components/task-table.tsx#TaskTable'],
  ],
  [
    'corpus-b',
    'graph',
    'what calls generateSlug',
    [
      'src/lib/services/departments.ts#createDepartment',
      'src/lib/services/projects.ts#createProject',
    ],
  ],

  // ---------- mono (committed fixture) ----------
  ['mono', 'exact', 'roundMoney', ['packages/shared/src/money.ts#roundMoney']],
  ['mono', 'exact', 'runCheckout', ['packages/payments/src/checkout-flow.ts#runCheckout']],

  ['mono', 'cross-package', 'calculate fee', ['packages/payments/src/fee.ts#calculateFee']],
  ['mono', 'cross-package', 'round money amount', ['packages/shared/src/money.ts#roundMoney']],
  ['mono', 'cross-package', 'charge handler', ['packages/api/src/charge.ts#chargeHandler']],
  [
    'mono',
    'cross-package',
    'stripe processor',
    ['packages/payments/src/stripe.ts#StripeProcessor'],
  ],
  ['mono', 'cross-package', 'submit checkout from web', ['apps/web/src/checkout.ts#submit']],

  [
    'mono',
    'graph',
    'what calls roundMoney',
    ['packages/api/src/report.js#report', 'packages/payments/src/fee.ts#calculateFee'],
  ],
  [
    'mono',
    'graph',
    'what calls calculateFee',
    [
      'apps/web/src/checkout.ts#submit',
      'packages/api/src/charge.ts#chargeHandler',
      'packages/payments/src/checkout-flow.ts#lazyFee',
      'packages/payments/src/service.ts#PaymentService.charge',
    ],
  ],
];

// Ambiguous: the first key is the one the query names best (grade 3), the rest are plausible
// alternatives (grade 2). Every other label: each key is a full target (grade 3).
function expectedOf(label, keys) {
  return keys.map((key, index) => ({ key, grade: label === 'ambiguous' && index > 0 ? 2 : 3 }));
}

const seen = new Map();
export const cases = groups.map(([corpus, label, query, keys]) => {
  const group = `${corpus}/${label}`;
  const index = seen.get(group) ?? 0;
  seen.set(group, index + 1);
  return {
    id: `${corpus}-${label}-${String(index + 1).padStart(2, '0')}`,
    corpus,
    label,
    split: index % 3 === 2 ? 'holdout' : 'dev',
    query,
    expected: expectedOf(label, keys),
  };
});
