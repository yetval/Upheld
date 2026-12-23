import type { Check, Note, Report } from '../evidence/types.ts';
import type { Probe } from '../probes/context.ts';
import type { Inventory } from '../discovery/inventory.ts';

/** Makes control, escape and bidirectional characters visible instead of letting the terminal act on them. */
export const safe = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const COLORS = { PASS: 32, FAIL: 31, SKIP: 33, ERROR: 35, dim: 2 } as const;
const paint = (on: boolean) => (k: keyof typeof COLORS, s: string) => (on ? `\u001b[${COLORS[k]}m${s}\u001b[0m` : s);
const at = (c: Pick<Check, 'source'>) => safe(c.source.path) + (c.source.line ? `:${c.source.line}` : '');
const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`;

export function renderReport(r: Report, opts: { color: boolean; verbose: boolean }): string {
  const c = paint(opts.color), out: string[] = [];
  const order = { FAIL: 0, ERROR: 1, PASS: 2, SKIP: 3 };
  const width = Math.min(34, Math.max(12, ...r.checks.map(x => safe(x.title).length)));
  for (const x of [...r.checks].sort((a, b) => order[a.status] - order[b.status])) {
    out.push(`${c(x.status, x.status.padEnd(5))} ${x.kind.padEnd(8)} ${cut(safe(x.title), width).padEnd(width)}  ${safe(x.summary)}`);
    if (x.status === 'FAIL' || x.status === 'ERROR' || opts.verbose) {
      out.push(c('dim', `      ${at(x)}  ${x.reason}`));
      if (x.next) out.push(`      ${safe(x.next)}`);
      if (opts.verbose && x.evidence) for (const [k, v] of Object.entries(x.evidence)) out.push(c('dim', `      ${k}: ${safe(Array.isArray(v) ? v.join('; ') || 'none' : String(v))}`));
    }
  }
  const v = r.coverage;
  out.push('', `${v.conclusive} of ${plural(r.checks.length, 'check')} conclusive · ${v.passed} passed · ${v.failed} failed · ${v.skipped} skipped${v.errors ? ` · ${v.errors} errors` : ''}`,
    c('dim', `Claude Code ${r.runtime.observedVersion ?? r.runtime.claudeVersion} on ${r.runtime.platform} · not covered: ${r.scopes.omitted.join(', ')}`));
  if (!r.complete) out.push('The run is incomplete, so passing checks do not describe the whole setup.');
  if (r.exitCode === 3) out.push(v.passed ? 'Strict mode: skipped checks count as a gap.' : 'Nothing was proven about this setup.');
  if (r.notes.length) out.push(...(opts.verbose ? ['', ...renderNotes(r.notes)] : [c('dim', `${plural(r.notes.length, 'note')} on omitted or replaced content; use --verbose to list them`)]));
  return out.join('\n') + '\n';
}

export const renderNotes = (notes: Note[]) => notes.map(n => `${n.action.padEnd(11)} ${safe(n.path)}${n.pointer ? ` ${safe(n.pointer)}` : ''}  ${safe(n.detail)}`);

export function renderScan(inv: Inventory, probes: Probe[], notes: Note[]): string {
  const out: string[] = [];
  const width = Math.min(40, Math.max(12, ...probes.map(p => safe(p.title).length)));
  for (const p of probes) {
    const v = typeof p.run === 'function' ? 'will test' : p.run.reason === 'NOT_RUN' ? 'will test' : `${p.run.status.toLowerCase()}: ${p.run.summary}`;
    out.push(`${p.kind.padEnd(8)} ${cut(safe(p.title), width).padEnd(width)}  ${at(p)}  ${safe(v)}`);
  }
  if (!probes.length) out.push('No Claude Code configuration found here.');
  out.push('', `${plural(probes.length, 'item')} · scopes: ${inv.scopes.join(', ')} · not covered: ${inv.omittedScopes.join(', ')}`);
  if (notes.length) out.push('', ...renderNotes(notes));
  return out.join('\n') + '\n';
}
