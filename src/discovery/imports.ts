import fs from 'node:fs';
import path from 'node:path';
import type { Source } from '../evidence/types.ts';
import { safeRelative } from '../fixtures/paths.ts';
import { LIMITS, type Inventory, type MemoryItem } from './inventory.ts';

export interface ImportItem { from: MemoryItem; target: string; via: string; state: 'ok' | 'missing' | 'external' | 'cycle' | 'depth'; source: Source; children: string[] }

const MAX_HOPS = 4;

/** Finds `@path` references outside code spans and code blocks. */
export function extractImports(text: string): { raw: string; line: number }[] {
  const out: { raw: string; line: number }[] = [];
  let fence: string | null = null;
  text.split('\n').forEach((l, i) => {
    const f = /^\s*(```|~~~)/.exec(l)?.[1];
    if (f) { fence = fence === null ? f : fence === f ? null : fence; return; }
    if (fence) return;
    for (const m of l.replace(/`[^`]*`/g, '').matchAll(/(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w.][\w./-]*)/g)) {
      const raw = m[1]!.replace(/[.,;:]+$/, '');
      // `@name` without a path or extension is far more often a mention than an import.
      if (raw.includes('/') || /\.\w+$/.test(raw)) out.push({ raw, line: i + 1 });
    }
  });
  return out;
}

export function resolveImports(inv: Inventory): ImportItem[] {
  const items: ImportItem[] = [];
  const visit = (from: MemoryItem, text: string, file: string, via: string, stack: string[]) => {
    for (const { raw, line } of extractImports(text)) {
      const source: Source = { scope: from.scope, path: via, line };
      const add = (state: ImportItem['state'], target: string) => items.push({ from, target, via, state, source, children: [] });
      const target = raw.startsWith('~') || raw.startsWith('/') ? null : path.posix.normalize(path.posix.join(path.posix.dirname(file), raw));
      if (from.root === 'home' || !target || !safeRelative(target)) { add('external', raw); continue; }
      if (stack.includes(target)) { add('cycle', target); continue; }
      if (!inv.files.has(target)) { add('missing', target); continue; }
      if (stack.length > MAX_HOPS) { add('depth', target); continue; }
      if (items.some(i => i.from === from && i.target === target)) continue;
      add('ok', target);
      // Only Markdown is opened, to follow nested imports. Anything else is checked by name alone.
      if (!/\.mdx?$/i.test(target)) continue;
      const abs = path.join(inv.root, target);
      try {
        const st = fs.lstatSync(abs);
        if (st.isFile() && st.size <= LIMITS.bytes) { inv.read.add(abs); visit(from, fs.readFileSync(abs, 'utf8'), target, target, [...stack, target]); }
      } catch { inv.notes.push({ path: target, action: 'excluded', detail: 'unreadable import' }); }
    }
  };
  for (const m of inv.memory) visit(m, m.fm?.body ?? m.text, m.path, m.path, [m.path]);
  return items;
}
