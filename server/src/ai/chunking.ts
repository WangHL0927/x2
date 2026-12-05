// 改编自内部知识库的分片实现
export type ChunkText = { heading_path: string; text: string };

export const TARGET_CHARS = 800;

export function splitMarkdown(content: string): ChunkText[] {
  const chunks: ChunkText[] = [];
  let section = "";
  let subsection = "";
  let block: string[] = [];
  let paragraphs: string[] = [];
  let length = 0;
  let fence: string | undefined;

  function flushChunk() {
    if (!paragraphs.length) return;
    chunks.push({ heading_path: [section, subsection].filter(Boolean).join(" > "), text: paragraphs.join("\n\n") });
    paragraphs = [];
    length = 0;
  }

  function flushBlock() {
    if (!block.length) return;
    const text = block.join("\n");
    const chars = Array.from(text).length;
    if (length + 2 + chars > TARGET_CHARS) flushChunk();
    length += (paragraphs.length ? 2 : 0) + chars;
    paragraphs.push(text);
    block = [];
  }

  for (const line of content.split(/\r\n|\n|\r/)) {
    if (fence) {
      block.push(line);
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = undefined;
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (opening && (opening[1][0] === "~" || !opening[2].includes("`"))) {
      fence = opening[1];
      block.push(line);
      continue;
    }
    const heading = /^ {0,3}(#{2,3})(?:[ \t]+(.*)|$)/.exec(line);
    if (heading) {
      flushBlock();
      flushChunk();
      const title = (heading[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
      if (heading[1] === "##") {
        section = title;
        subsection = "";
      } else {
        subsection = title;
      }
      continue;
    }
    if (line.trim()) block.push(line);
    else flushBlock(); // A contiguous Markdown table stays in one block.
  }

  flushBlock();
  flushChunk();
  return chunks.length ? chunks : [{ heading_path: "", text: content.trim() }];
}

export type AnalysisChunk = {
  page_id: string; rev: number; start: number; end: number; heading_path: string; text: string;
};

function partition(chunk: AnalysisChunk, boundaries: { index: number; heading_path: string }[]) {
  let start = chunk.start;
  return boundaries.map(({ index, heading_path }, i) => {
    const text = chunk.text.slice(index, boundaries[i + 1]?.index);
    const end = start + Array.from(text).length;
    const piece = { ...chunk, start, end, heading_path, text };
    start = end;
    return piece;
  });
}

function markdownParts(chunk: AnalysisChunk, level: number) {
  const boundaries = [{ index: 0, heading_path: chunk.heading_path }];
  const headings: { depth: number; title: string }[] = [];
  let fence: string | undefined;
  let table = false;
  const lines = [...chunk.text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)].filter(line => line[0].length > 0);
  for (const [i, match] of lines.entries()) {
    const line = match[0].replace(/[\r\n]+$/, '');
    const index = match.index;
    const add = (heading_path = chunk.heading_path) => {
      if (index) boundaries.push({ index, heading_path });
      else boundaries[0].heading_path = heading_path;
    };
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) {
        fence = undefined;
        if (level === 2 && lines[i + 1]) boundaries.push({
          index: lines[i + 1].index, heading_path: chunk.heading_path
        });
      }
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (opening && (opening[1][0] === '~' || !opening[2].includes('`'))) {
      fence = opening[1];
      if (level === 2) add();
      continue;
    }
    if (level === 0) {
      const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line);
      if (!heading) continue;
      const depth = heading[1].length;
      while (headings.length && headings.at(-1)!.depth >= depth) headings.pop();
      headings.push({ depth, title: (heading[2] ?? '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim() });
      add(headings.map(({ title }) => title).filter(Boolean).join(' > '));
    } else if (level === 1 && !line.trim() && lines[i + 1]?.[0].trim()) {
      boundaries.push({ index: lines[i + 1].index, heading_path: chunk.heading_path });
    } else if (level === 2) {
      const inTable: boolean = (table && line.includes('|')) || (
        line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1]?.[0] ?? '')
      );
      if (table !== inTable && boundaries.at(-1)?.index !== index) add();
      table = inTable;
    }
  }
  return partition(chunk, boundaries.filter((entry, i) => entry.index !== boundaries[i - 1]?.index));
}

function subdivisions(chunk: AnalysisChunk, level: number) {
  if (level < 3) return markdownParts(chunk, level);
  const boundaries = [...chunk.text.matchAll(/(?:[。！？!?]+|\.(?=\s)|\r\n|\r|\n)\s*/gu)]
    .map(match => match.index + match[0].length).filter(index => index < chunk.text.length);
  return partition(chunk, [0, ...boundaries].map(index => ({ index, heading_path: chunk.heading_path })));
}

function pointSlice(chunk: AnalysisChunk, points: string[], start: number, end: number): AnalysisChunk {
  return { ...chunk, start: chunk.start + start, end: chunk.start + end, text: points.slice(start, end).join('') };
}

export function bisectAnalysisChunk(chunk: AnalysisChunk): AnalysisChunk[] | undefined {
  const points = Array.from(chunk.text);
  if (points.length < 2) return;
  const middle = points.length / 2;
  for (let level = chunk.heading_path ? 1 : 0; level < 4; level++) {
    const pieces = subdivisions(chunk, level);
    const right = pieces.slice(1).reduce<AnalysisChunk | undefined>((closest, part) =>
      !closest || Math.abs(part.start - chunk.start - middle) < Math.abs(closest.start - chunk.start - middle)
        ? part : closest, undefined);
    if (right && Math.abs(right.start - chunk.start - middle) <= middle / 2) {
      const cut = right.start - chunk.start;
      return [{ ...pointSlice(chunk, points, 0, cut), heading_path: pieces[0].heading_path },
        { ...pointSlice(chunk, points, cut, points.length), heading_path: right.heading_path }];
    }
  }
  const cut = Math.floor(middle);
  return [pointSlice(chunk, points, 0, cut), pointSlice(chunk, points, cut, points.length)];
}

export function analysisChunks(page: { id: string; rev: number; body: string }, fits: (chunk: AnalysisChunk) => boolean,
  wholeFits = fits) {
  const whole = { page_id: page.id, rev: page.rev, start: 0, end: Array.from(page.body).length,
    heading_path: '', text: page.body };
  if (wholeFits(whole)) return [whole];
  const chunks: AnalysisChunk[] = [];
  function split(chunk: AnalysisChunk, level: number) {
    if (fits(chunk)) {
      chunks.push(chunk);
      return;
    }
    if (level < 4) {
      let pending: AnalysisChunk | undefined;
      for (const part of subdivisions(chunk, level)) {
        const combined = pending && { ...pending, end: part.end, text: pending.text + part.text };
        if (combined && pending!.heading_path === part.heading_path && fits(combined)) {
          pending = combined;
        } else {
          if (pending) split(pending, level + 1);
          pending = part;
        }
      }
      if (pending) split(pending, level + 1);
      return;
    }
    const points = Array.from(chunk.text);
    for (let start = 0; start < points.length;) {
      let low = start + 1;
      let high = points.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fits(pointSlice(chunk, points, start, middle))) low = middle;
        else high = middle - 1;
      }
      const part = pointSlice(chunk, points, start, low);
      if (low === start + 1 && !fits(part)) {
        // Preserve the rest of an unfit range so it cannot silently vanish from the plan.
        chunks.push(pointSlice(chunk, points, start, points.length));
        return;
      }
      chunks.push(part);
      start = low;
    }
    if (!points.length) chunks.push(chunk);
  }
  split(whole, 0);
  return chunks;
}
