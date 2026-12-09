import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync, gunzipSync } from 'node:zlib';
import { reduceTemplates } from './reduce-templates.mjs';

const upstream = readFileSync(createRequire(import.meta.url).resolve('typescript'));
assert.equal(
  createHash('sha256').update(upstream).digest('hex'),
  '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675',
  'compiler build requires the upstream TypeScript 5.9.3 npm artifact',
);
const anchor =
  'function removeStringLiteralsMatchedByTemplateLiterals(types) {\n    const templates = filter(types, isPatternLiteralType);';
const source = upstream.toString();
assert.ok(source.includes(anchor));
const compiled = Buffer.from(
  source.replace(
    anchor,
    () =>
      `${anchor}\n    // KSD 5.9.3-ksd.1: narrow candidates, retain the stock match predicate.\n    if (templates.length > 32) return (${reduceTemplates.toString()})(types, templates, isTypeMatchedByTemplateLiteralOrStringMapping);`,
  ),
);
const asset = new URL('typescript-5.9.3-ksd.1.cjs.gz', import.meta.url);
if (process.argv.includes('--write')) writeFileSync(asset, gzipSync(compiled, { level: 9 }));
assert.ok(
  gunzipSync(readFileSync(asset)).equals(compiled),
  'compiler asset differs from reviewed source',
);
console.log(`typescript-5.9.3-ksd.1 ${createHash('sha256').update(compiled).digest('hex')}`);
