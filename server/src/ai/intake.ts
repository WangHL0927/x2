import { readFile } from 'node:fs/promises';
import { productName } from '../shared/index.ts';

export async function readIntake() {
  const text = (await readFile(new URL('../../prompts/intake.md', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('Empty intake standard');
  const sections = [...text.matchAll(/^## .+$/gm)];
  const [shared, draft] = sections;
  if (sections.length !== 2 || shared[0] !== '## What belongs in memory' || draft[0] !== '## How to write the draft') {
    throw new Error('intake.md must contain two sections in order: "## What belongs in memory" and "## How to write the draft"');
  }
  return { text, shared: text.slice(shared.index, draft.index).trimEnd() };
}

export async function readIntakeInstructions() {
  const [{ text }, procedure] = await Promise.all([
    readIntake(),
    readFile(new URL('../../prompts/intake-procedure.md', import.meta.url), 'utf8')
  ]);
  const steps = procedure.replace(/\r\n?/g, '\n').trim();
  if (!steps) throw new Error('Empty intake procedure');
  return steps.replaceAll('{{product}}', () => productName) + '\n\n# Intake standard\n\n' + text;
}
