// Enforces docs/decisions/10-code-and-dependencies.md: imports point down the layers, and only through index.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

const layers: Record<string, number> = {
  shared: 0, ai: 1, access: 2, catalog: 3, tasks: 3, board: 3, memory: 4, intake: 5, agent: 5, upkeep: 6, observe: 7, root: 8, scripts: 9
};
const server = join(import.meta.dirname, '..');
const files = ['src', 'scripts'].flatMap(dir =>
  readdirSync(join(server, dir), { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.ts')).map(file => join(dir, file)));

function moduleOf(file: string) {
  const parts = file.split('/');
  if (parts[0] === 'scripts') return 'scripts';
  return parts.length === 2 ? 'root' : parts[1];
}

const errors: string[] = [];
for (const file of files) {
  const from = moduleOf(file);
  if (!(from in layers)) errors.push(`${file}: directory ${from} is not in docs/decisions/10-code-and-dependencies.md`);
  const text = readFileSync(join(server, file), 'utf8');
  for (const [, spec] of text.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) {
    const target = normalize(join(dirname(file), spec));
    const to = moduleOf(target);
    if (to === from) continue;
    if (!target.startsWith('src/')) errors.push(`${file}: imports ${spec} outside src`);
    else if (!(layers[to] < layers[from])) errors.push(`${file}: ${from} must not import ${to}`);
    else if (to !== 'root' && relative(join('src', to), target) !== 'index.ts') {
      errors.push(`${file}: import ${to} through src/${to}/index.ts, not ${spec}`);
    }
  }
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`check-deps: ${files.length} files ok`);
