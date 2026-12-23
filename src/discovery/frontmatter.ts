import { parseDocument, LineCounter, isMap } from 'yaml';

export interface Frontmatter {
  data: Record<string, unknown>; body: string;
  /** Set when strict YAML rejects the block. Claude Code often recovers, so this is a note and never a verdict. */
  error: { line: number; message: string } | null;
  /** Original text of each top-level key, without the key itself. */
  raw: Record<string, string>;
  line(key: string): number;
}

/** YAML frontmatter with bounded aliases. Tags and anchors never run code. */
export function readFrontmatter(text: string): Frontmatter {
  const m = /^---[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text, error: null, raw: {}, line: () => 1 };
  const body = text.slice(m[0].length), raw: Record<string, string> = {}, lines: Record<string, number> = {};
  let key: string | null = null;
  m[1]!.split(/\r?\n/).forEach((l, i) => {
    const k = /^([\w-]+):(.*)$/.exec(l);
    if (k) { key = k[1]!; raw[key] = k[2]!; lines[key] = i + 2; } else if (key) raw[key] += `\n${l}`;
  });
  const line = (k: string) => lines[k] ?? 1;
  const lc = new LineCounter();
  const doc = parseDocument(m[1]!, { lineCounter: lc, prettyErrors: false });
  const recover = (message: string, offset = 0): Frontmatter =>
    ({ data: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, loose(v)])), body, raw, line, error: { line: lc.linePos(offset).line + 1, message } });
  if (doc.errors[0]) return recover('not strict YAML', doc.errors[0].pos[0]);
  try {
    if (doc.contents !== null && !isMap(doc.contents)) return recover('frontmatter is not a mapping');
    return { data: (doc.toJS({ maxAliasCount: 20 }) ?? {}) as Record<string, unknown>, body, error: null, raw, line };
  } catch { return recover('not strict YAML'); }
}

function loose(v: string): unknown {
  const t = v.trim();
  if (t === 'true' || t === 'false') return t === 'true';
  const items = t.split('\n').map(s => s.trim()).filter(s => s.startsWith('- '));
  return items.length ? items.map(s => unquote(s.slice(2))) : unquote(t.replace(/^\[|\]$/g, ''));
}
const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, '$2');
