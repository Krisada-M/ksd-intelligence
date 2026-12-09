import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Same census as the reported mobile workload; --small keeps the expensive type but drops the fan-out.
const small = process.argv[2] === '--small';
const root = mkdtempSync(join(tmpdir(), 'ei-resolve-perf-'));
mkdirSync(join(root, 'src'));
const put = (path, text) => writeFileSync(join(root, path), text);
put('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, jsx: 'preserve', types: [] }, include: ['src'] }));
put('src/field.ts', [
  'type Fields<T> = T extends readonly (infer V)[] ? `${number}` | `${number}.${Fields<V>}`',
  '  : T extends object ? { [K in keyof T & string]: K | `${K}.${Fields<T[K]>}` }[keyof T & string] : never;',
  'export declare function field<T>(options: { data: T; path: Fields<T> }): string;',
  'declare global { namespace JSX { interface Element { readonly text: string } } }',
  'export declare function Label(props: { value: string }): JSX.Element;',
].join('\n'));
let model = 'interface Level0 { label: string; values: readonly number[] }\n';
for (let i = 1; i <= 9; i++) {
  model += `interface Level${i} { left: Level${i - 1}; middle: Level${i - 1}; right: Level${i - 1} }\n`;
}
put('src/data.ts', model + 'export declare const data: Level9;\n');
for (let i = 0; i < (small ? 2 : 1463); i++) {
  const body = i % 16 === 0
    ? `import { field } from './field';\nimport { data } from './data';\nexport function model${i}(): string { return field({ data, path: 'left' }); }`
    : `export function model${i}(): string { return 'label-${i}'; }`;
  put(`src/model${i}.ts`, body);
  put(`src/screen${i}.tsx`, [
    "import { Label } from './field';",
    `import { model${i} } from './model${i}';`,
    `export function screen${i}() { return <Label value={model${i}()} />; }`,
  ].join('\n'));
}
if (!small) for (let i = 0; i < 565; i++) put(`asset${i}.txt`, '');
console.log(root);
