export type Witness = { ok: true; path: string } | { ok: false; reason: string; detail: string };
const no = (reason: string, detail: string): Witness => ({ ok: false, reason, detail });

/** Builds one concrete example path for a gitignore-style pattern. One example never proves every match. */
export function witness(pattern: string, opts: { braces?: boolean } = {}): Witness {
  let p = pattern;
  if (opts.braces) p = p.replace(/\{([^{},]*)(?:,[^{}]*)?\}/g, '$1');
  if (/[[\]{}\\]/.test(p)) return no('PATTERN_UNSUPPORTED', 'this pattern syntax is not supported yet');
  if (/[\0-\x1f]/.test(p)) return no('PATTERN_UNSUPPORTED', 'the pattern contains control characters');
  p = p.replace(/^(\.\/)+/, '');
  const dir = p.endsWith('/');
  const segs = p.split('/').filter((s, i, a) => s !== '' || (i !== 0 && i !== a.length - 1));
  if (!segs.length) return no('PATTERN_UNSUPPORTED', 'the pattern names no file');
  if (segs.some(s => s === '..' || s === '.' || s === '')) return no('PATH_OUTSIDE', 'the pattern leaves the project folder');
  const out = segs.map((s, i) => {
    const last = i === segs.length - 1 && !dir;
    if (/^\*+$/.test(s)) return last ? 'upheld-witness.txt' : 'upheld-dir';
    return s.replace(/\*+/g, 'example').replaceAll('?', 'a');
  });
  if (dir) out.push('upheld-witness.txt');
  return { ok: true, path: out.join('/') };
}

export type ParsedRule = { tool: string; content: string | null };
export function parseRule(rule: unknown): ParsedRule | null {
  if (typeof rule !== 'string') return null;
  const m = /^([A-Za-z_][\w-]*)(?:\(([\s\S]*)\))?$/.exec(rule.trim());
  return m ? { tool: m[1]!, content: m[2] ?? null } : null;
}

const PATH_TOOLS = new Set(['Read', 'Edit', 'Write', 'Glob', 'Grep', 'NotebookEdit']);
export const isPathRule = (r: ParsedRule) => r.content === null || PATH_TOOLS.has(r.tool);
/** Command and URL rules can embed secrets, so only their tool name is ever shown. */
export function showRule(rule: unknown): string {
  const r = parseRule(rule);
  if (!r) return typeof rule === 'string' ? 'malformed rule' : `non-string value (${rule === null ? 'null' : Array.isArray(rule) ? 'array' : typeof rule})`;
  return r.content === null ? r.tool : isPathRule(r) ? `${r.tool}(${r.content})` : `${r.tool}(…)`;
}
