import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { it } from 'node:test';
import { gunzipSync } from 'node:zlib';

it('retains the stock union members for overlapping, suffix and unanchored patterns', () => {
  const require = createRequire(import.meta.url);
  const stock = require('typescript');
  const dir = mkdtempSync(join(tmpdir(), 'ei-union-'));
  try {
    const asset = new URL('../../compiler/typescript-5.9.3-ksd.1.cjs.gz', import.meta.url);
    const candidate = join(dir, 'candidate.cjs');
    writeFileSync(candidate, gunzipSync(readFileSync(asset)));
    const forms = Array.from({ length: 40 }, (_, i) => `\`row${i}.\${number}\``);
    const long = 'x'.repeat(80);
    forms.push('`${string}:end`', '`${number}`', 'Uppercase<string>', `\`${long}A\${number}\``);
    const values = ['row12.3', 'row12.no', '42', 'HELLO', '📱:end', `${long}B1`, `${long}A2`];
    const path = join(dir, 'input.ts');
    writeFileSync(
      path,
      `type U = ${[...forms, ...values.map((v) => JSON.stringify(v))].join(' | ')};`,
    );
    const members = (ts) => {
      const program = ts.createProgram([path, require.resolve('typescript/lib/lib.es5.d.ts')], {
        noLib: true,
      });
      const checker = program.getTypeChecker();
      const alias = program.getSourceFile(path).statements[0];
      return checker
        .getTypeFromTypeNode(alias.type)
        .types.map((t) => checker.typeToString(t))
        .sort();
    };
    const expected = members(stock);
    assert.ok(expected.includes('"row12.no"') && !expected.includes('"row12.3"'));
    assert.deepEqual(members(require(candidate)), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
