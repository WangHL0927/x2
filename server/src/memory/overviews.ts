// An overview is an ordinary page whose list lines each end with a link to one detail page.
// The server owns these lines. Models supply the entry text only.

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
// The last page link on a list line names its detail. Earlier links are references.
const entryLine = new RegExp(String.raw`^\s*[-*+]\s+(.*)\[(?:\\.|[^\\\[\]])*\]\(page:(${uuid})\)(.*)$`, 'i');
const fenceLine = /^\s*(?:`{3,}|~{3,})/;

export type OverviewEntry = { id: string; title: string; entry: string };

function renderEntry({ id, title, entry }: OverviewEntry) {
  return `- ${entry} [${title.replace(/\s+/gu, ' ').replace(/[\\[\]]/g, '\\$&')}](page:${id})`;
}

export function renderOverview(intro: string, entries: OverviewEntry[]) {
  return `${intro}\n\n${entries.map(renderEntry).join('\n')}`;
}

export function overviewEntries(body: string) {
  const entries = new Map<string, { line: number; text: string; entry: string; ends: boolean }>();
  let fenced = false;
  body.split('\n').forEach((text, line) => {
    if (fenceLine.test(text)) fenced = !fenced;
    const match = fenced ? null : entryLine.exec(text);
    if (!match) return;
    const id = match[2].toLowerCase();
    // An edit may add text after the link. A line that ends with the link wins over one that only mentions the page.
    // Notes usually stand above the list, so the last such line is the entry.
    const ends = !match[3].trim();
    const found = entries.get(id);
    if (!found || ends || !found.ends) entries.set(id, { line, text: text.trim(), entry: match[1].trim(), ends });
  });
  return entries;
}

export function setOverviewEntries(body: string, entries: OverviewEntry[]) {
  const existing = overviewEntries(body);
  const lines = body.split('\n');
  const added = [];
  for (const entry of entries) {
    const line = existing.get(entry.id)?.line;
    if (line === undefined) added.push(renderEntry(entry));
    else lines[line] = renderEntry(entry);
  }
  if (!added.length) return lines.join('\n');
  const last = Math.max(-1, ...[...existing.values()].map(({ line }) => line));
  if (last < 0) return `${lines.join('\n').trimEnd()}\n\n${added.join('\n')}`;
  lines.splice(last + 1, 0, ...added);
  return lines.join('\n');
}

export function removeOverviewEntries(body: string, ids: string[]) {
  const existing = overviewEntries(body);
  const removed = new Set(ids.map(id => existing.get(id)?.line));
  return body.split('\n').filter((_text, line) => !removed.has(line)).join('\n');
}

// Joining the blocks restores the body exactly. Headings stand alone; fences, tables and indented
// continuations stay with the text they belong to.
export function markdownBlocks(body: string) {
  const blocks: string[] = [];
  let current = '';
  let fence: string | undefined;
  let boundary = false;
  for (const line of body.split(/(?<=\n)/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    const heading = !fence && /^ {0,3}#{1,6}(?:\s|$)/.test(line);
    if (!fence && line.trim() && current.trim() && (heading || (boundary && !/^(?: {2,}|\t)/.test(line)))) {
      blocks.push(current);
      current = '';
    }
    current += line;
    if (fence) {
      if (marker?.startsWith(fence)) fence = undefined;
      boundary = false;
    } else {
      fence = marker;
      boundary = heading || (!line.trim() && !!current.trim());
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

export function blockProblems(count: number, details: { blocks: number[] }[]) {
  const problems = details.length < 2 ? ['A split needs at least two details'] : [];
  const seen = new Set<number>();
  for (const { blocks } of details) {
    if (!blocks.length) problems.push('Every detail needs at least one block');
    for (const block of blocks) {
      if (block < 1 || block > count) problems.push(`Block ${block} does not exist`);
      else if (seen.has(block)) problems.push(`Block ${block} is assigned twice`);
      seen.add(block);
    }
  }
  const missing = Array.from({ length: count }, (_block, index) => index + 1).filter(block => !seen.has(block));
  if (missing.length) problems.push(`Unassigned blocks: ${missing.join(', ')}`);
  return problems;
}

export function detailBody(blocks: string[], numbers: number[]) {
  let body = '';
  let previous = 0;
  for (const number of [...numbers].sort((a, b) => a - b)) {
    // Blocks that were not neighbours need their own blank line.
    if (previous && number !== previous + 1) body = `${body.trimEnd()}\n\n`;
    body += blocks[number - 1];
    previous = number;
  }
  return body.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
}
