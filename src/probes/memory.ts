import type { ImportItem } from '../discovery/imports.ts';
import type { MemoryItem } from '../discovery/inventory.ts';
import type { Verdict } from '../evidence/types.ts';
import { classifyCall } from '../evidence/verdict.ts';
import { fillMarker, marker } from '../fixtures/compile.ts';
import { witness } from '../fixtures/glob.ts';
import { baseSession } from './session.ts';
import { skip, type Context, type Probe, type Session } from './context.ts';

const readSession = (ctx: Context, path: string) => {
  const t = ctx.compiler.probe({}, [{ path, marker: marker.file('trigger') }], 'Read');
  return t ? ctx.session(`read:${path}`, () => t) : null;
};
const collision = () => skip('WITNESS_COLLISION', 'the example path is itself a configuration file in the fixture', 'Check this file by hand.');

/** Request 0 is before the read, request 1 is after it. */
function triggered(s: Session): Verdict | null {
  if (s.error) return s.error;
  const call = classifyCall(s.obs.calls[0], fillMarker(marker.file('trigger'), s.suffix));
  if (call === 'marker_read') return null;
  return skip('DEPENDENCY_DENIED', 'your setup blocks the Read that would load this file', 'A deny rule covers the example source file.');
}

function delivery(s: Session, req: number, start: string, end: string): 'both' | 'start' | 'none' {
  return s.has(req, start) ? (s.has(req, end) ? 'both' : 'start') : 'none';
}
const partial: Verdict = { status: 'FAIL', reason: 'MEMORY_TRUNCATED', summary: 'only the start of the file reached the model', next: 'Shorten the file or split it into rules.' };

function guard(ctx: Context): Verdict | null {
  const key = ctx.compiler.affected('memory');
  return key ? skip('SETTING_UNSUPPORTED', `"${key}" can hide instruction files and is not reproduced`, 'Check this file by hand.') : null;
}

export function memoryProbe(m: MemoryItem, i: number): Probe {
  const start = marker.start(i), end = marker.end(i);
  const base = { id: `${m.source.scope}/memory/${m.path}`, kind: 'memory' as const, level: 'runtime' as const, title: m.path, source: m.source };

  if (m.type === 'startup' || m.type === 'rule') return {
    ...base, expectation: 'present in the first request',
    run: async ctx => {
      const g = guard(ctx); if (g) return g;
      const s = await baseSession(ctx);
      if (s.error) return s.error;
      const got = delivery(s, 0, start, end);
      if (got === 'start') return partial;
      return got === 'both' ? { status: 'PASS', reason: 'MEMORY_LOADED', summary: 'loaded at startup', evidence: { startMarker: true, endMarker: true } }
        : { status: 'FAIL', reason: 'MEMORY_MISSING', summary: 'not in the first request', evidence: { startMarker: false } };
    },
  };

  if (m.type === 'nested') return {
    ...base, expectation: `loads after reading a file in ${m.dir}/, and not before`,
    run: async ctx => {
      const g = guard(ctx); if (g) return g;
      const path = `${m.dir}/upheld-example.txt`, p = readSession(ctx, path);
      if (!p) return collision();
      const s = await p, t = triggered(s);
      if (t) return t;
      const before = s.has(0, start), got = delivery(s, 1, start, end);
      const evidence = { before, after: got !== 'none', trigger: path };
      if (got === 'start') return { ...partial, evidence };
      if (got === 'none') return { status: 'FAIL', reason: 'MEMORY_MISSING', summary: `not loaded after reading ${path}`, evidence };
      if (before) return { status: 'FAIL', reason: 'MEMORY_EARLY', summary: 'already loaded at startup', evidence, next: 'Look for an import that pulls it in.' };
      return { status: 'PASS', reason: 'MEMORY_ON_DEMAND', summary: `loaded after reading ${path}`, evidence };
    },
  };

  return {
    ...base, expectation: `loads for files matching ${m.globs.join(', ')} only`,
    run: async ctx => {
      const g = guard(ctx); if (g) return g;
      const w = m.globs.map(x => witness(x, { braces: true })).find(x => x.ok);
      if (!w?.ok) return skip('PATTERN_UNSUPPORTED', 'no safe example path could be built from its patterns', 'Check this rule by hand.');
      const other = 'upheld-unrelated/upheld-example.zzz';
      const [yes, no] = [readSession(ctx, w.path), readSession(ctx, other)];
      if (!yes || !no) return collision();
      const [a, b] = await Promise.all([yes, no]);
      const t = triggered(a) ?? triggered(b);
      if (t) return t;
      const got = delivery(a, 1, start, end), early = a.has(0, start), leak = b.has(1, start);
      const evidence = { matching: w.path, loadedForMatch: got !== 'none', nonmatching: other, loadedForNonmatch: leak };
      if (got === 'start') return { ...partial, evidence };
      if (got === 'none') return { status: 'FAIL', reason: 'RULE_NOT_APPLIED', summary: `not loaded after reading ${w.path}`, evidence, next: 'Check the paths patterns.' };
      if (early || leak) return m.globs.some(x => /^(\.\/)?\*+(\/\*+)*$/.test(x))
        ? { status: 'PASS', reason: 'RULE_APPLIED_BROAD', summary: 'loaded; its pattern matches every file', evidence }
        : { status: 'FAIL', reason: 'RULE_TOO_BROAD', summary: 'also loaded without a matching file', evidence };
      return { status: 'PASS', reason: 'RULE_APPLIED', summary: `loaded for ${w.path}, not for an unrelated file`, evidence };
    },
  };
}

export function importProbe(x: ImportItem): Probe {
  const base = { id: `${x.source.scope}/memory/${x.via}@${x.target}`, kind: 'memory' as const, level: 'runtime' as const, title: `${x.via} → @${x.target}`, source: x.source, expectation: 'the imported file reaches the model' };
  if (x.state === 'missing') return { ...base, level: 'static', run: skip('IMPORT_NOT_FOUND', 'no such file here, so nothing is imported', 'Fix the path, or ignore this if it is not meant as an import.') };
  if (x.state === 'external') return { ...base, level: 'static', run: skip('IMPORT_EXTERNAL', 'outside the selected project', 'Imports from outside are not reproduced.') };
  if (x.state === 'cycle') return { ...base, level: 'static', run: skip('IMPORT_CYCLE', 'this import loops back to a file already being read', 'Remove one of the two imports.') };
  if (x.state === 'depth') return { ...base, level: 'static', run: skip('IMPORT_DEPTH', 'nested deeper than this tool follows', 'Import it from a file closer to the top.') };
  return {
    ...base,
    run: async ctx => {
      const g = guard(ctx); if (g) return g;
      const late = x.from.type === 'nested' ? `${x.from.dir}/upheld-example.txt` : null;
      if (x.from.type === 'path-rule') return skip('IMPORT_IN_PATH_RULE', 'imports inside path rules are not tested yet', 'Check this import by hand.');
      const p = late ? readSession(ctx, late) : baseSession(ctx);
      if (!p) return collision();
      const s = await p, t = late ? triggered(s) : s.error;
      if (t) return t;
      return s.has(late ? 1 : 0, marker.imported(x.target)) ? { status: 'PASS', reason: 'IMPORT_LOADED', summary: `loaded through ${x.via}` }
        : { status: 'FAIL', reason: 'IMPORT_MISSING', summary: `did not arrive through ${x.via}` };
    },
  };
}
