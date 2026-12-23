import type { ImportItem } from '../discovery/imports.ts';
import type { Inventory, SettingsFile } from '../discovery/inventory.ts';
import type { Verdict } from '../evidence/types.ts';
import { skip, type Probe } from './context.ts';
import { denyProbe } from './deny.ts';
import { importProbe, memoryProbe } from './memory.ts';
import { hookProbe, skillProbe } from './session.ts';
import { settingsProbe } from './settings.ts';

/** `load` is null for `scan`, which never asks the CLI anything. */
export function plan(inv: Inventory, imports: ImportItem[], load: Map<SettingsFile, Verdict> | null): Probe[] {
  const dropped = (f: SettingsFile) => ['SETTINGS_INVALID_JSON', 'SETTINGS_NOT_LOADED'].includes(load?.get(f)?.reason ?? (f.doc.error ? 'SETTINGS_INVALID_JSON' : ''));
  const gate = (f: SettingsFile, p: Probe): Probe =>
    dropped(f) ? { ...p, run: skip('SOURCE_NOT_LOADED', 'its settings file was dropped, so this entry is not in effect', `Fix ${f.path} first.`) } : p;
  const perEvent = new Map<string, number>();
  const probes = [
    ...inv.settings.map(f => settingsProbe(f, load?.get(f) ?? (f.doc.error
      ? { status: 'FAIL', reason: 'SETTINGS_INVALID_JSON', summary: `invalid JSON near line ${f.doc.error.line}, so nothing in this file is in effect` }
      : skip('NOT_RUN', 'needs a test run', 'Run agent-setup-test test.')))),
    ...inv.deny.map(d => gate(d.file, denyProbe(d))),
    ...inv.hooks.map(h => {
      const k = `${h.source.scope}:${h.event}`, n = (perEvent.get(k) ?? 0) + 1;
      perEvent.set(k, n);
      const slug = typeof h.matcher === 'string' ? h.matcher.toLowerCase().replace(/[^a-z0-9_]+/g, '-').slice(0, 40) || 'all' : 'all';
      return gate(h.file, hookProbe(h, inv.hooks, slug));
    }),
    ...inv.skills.map((s, i) => skillProbe(s, i, inv.skills)),
    ...inv.memory.map(memoryProbe),
    ...imports.map(importProbe),
    ...inv.mcp.map((m): Probe => ({ id: `${m.scope}/mcp/${m.name}`, kind: 'mcp', level: 'static', title: m.name, source: m.source, expectation: 'the server connects and lists tools',
      run: skip('MCP_INVENTORY_ONLY', 'server never started', 'MCP servers are listed but not tested in this release.') })),
  ];
  const seen = new Map<string, number>();
  return probes.map(p => { const n = (seen.get(p.id) ?? 0) + 1; seen.set(p.id, n); return n > 1 ? { ...p, id: `${p.id}~${n}` } : p; });
}
