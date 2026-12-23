import { ADAPTER } from '../adapters/claude/launch.ts';
import { resolveImports } from '../discovery/imports.ts';
import { discover } from '../discovery/inventory.ts';
import type { Check, Kind, Report, Scope, Verdict, WorkerInput } from '../evidence/types.ts';
import { exitCode } from '../evidence/verdict.ts';
import { Compiler } from '../fixtures/compile.ts';
import { Context } from '../probes/context.ts';
import { plan } from '../probes/plan.ts';
import { loadSettings } from '../probes/settings.ts';
import { cleanup, newRunId, runWorker, WorkerError } from '../runtime/docker.ts';
import { docker, resolveImage } from '../runtime/image.ts';

declare const TOOL_VERSION: string | undefined;
export const toolVersion = () => (typeof TOOL_VERSION === 'string' ? TOOL_VERSION : 'dev');

export interface TestOptions { dir: string; scopes: Scope[]; only: Kind[] | null; version: string; timeoutMs: number; strict: boolean; concurrency: number; onInput?: (i: WorkerInput) => void }

function pool(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(ok => waiting.push(ok)); else active++;
    try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}

export function scan(dir: string, scopes: Scope[]) {
  const inv = discover(dir, scopes), imports = resolveImports(inv);
  const compiler = new Compiler(inv, imports, new Set());
  compiler.compile();
  return { inv, probes: plan(inv, imports, null), notes: [...inv.notes, ...compiler.notes] };
}

export async function test(o: TestOptions): Promise<{ report: Report; read: Set<string> }> {
  const started = Date.now(), runId = newRunId();
  const inv = discover(o.dir, o.scopes), imports = resolveImports(inv);
  const image = await resolveImage(o.version);
  const platform = await docker(['image', 'inspect', image, '--format', '{{.Os}}/{{.Architecture}}']);
  const slot = pool(o.concurrency);
  let stopping = false;
  const execute = (input: WorkerInput) => slot(() => {
    if (stopping) throw new WorkerError('INTERRUPTED', 'the run was interrupted');
    o.onInput?.(input);
    return runWorker(image, runId, input);
  });

  // Ctrl-C removes this run's containers. The second pass catches one that was still being created during the first.
  const stop = () => {
    stopping = true;
    void cleanup(runId).then(() => new Promise(ok => setTimeout(ok, 600))).then(() => cleanup(runId)).finally(() => process.exit(2));
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    const loadCtx = new Context(inv, imports, new Compiler(inv, imports, new Set()), execute, o);
    const attempt = async (fn: () => Promise<Verdict>): Promise<Verdict> => {
      try { return await fn(); } catch (e) {
        if (e instanceof WorkerError) return { status: 'ERROR', reason: e.code, summary: e.message, next: 'The runner broke. This says nothing about your setup.' };
        throw e;
      }
    };
    let load: Awaited<ReturnType<typeof loadSettings>> = new Map();
    const failed = await attempt(async () => { load = await loadSettings(inv.settings, loadCtx); return { status: 'PASS', reason: '', summary: '' }; });
    if (failed.status === 'ERROR') load = new Map(inv.settings.map(f => [f, failed]));

    const unloaded = new Set([...load].filter(([, v]) => ['SETTINGS_INVALID_JSON', 'SETTINGS_NOT_LOADED'].includes(v.reason)).map(([f]) => f.path));
    const compiler = new Compiler(inv, imports, unloaded);
    compiler.compile();
    const ctx = new Context(inv, imports, compiler, execute, o);
    const all = plan(inv, imports, load);
    const probes = all.filter(p => !o.only || o.only.includes(p.kind) || p.kind === 'settings');
    const checks = await Promise.all(probes.map(async (p): Promise<Check> => {
      const t = Date.now();
      const v = typeof p.run === 'function' ? await attempt(() => (p.run as (c: Context) => Promise<Verdict>)(ctx)) : p.run;
      const { run: _, ...base } = p;
      const check: Check = { ...base, ...v, durationMs: typeof p.run === 'function' ? Date.now() - t : 0 };
      return check;
    }));
    const count = (s: Check['status']) => checks.filter(c => c.status === s).length;
    const code = exitCode(checks, o.strict, o.only);
    const report: Report = {
      schemaVersion: 1, toolVersion: toolVersion(),
      runtime: { claudeVersion: o.version, observedVersion: ctx.observedVersion, adapter: ADAPTER, image, platform },
      scopes: { selected: o.scopes, omitted: inv.omittedScopes }, fixtureFingerprint: compiler.fingerprint(),
      coverage: { discovered: all.length, applicable: checks.filter(c => c.level === 'runtime').length, conclusive: count('PASS') + count('FAIL'), passed: count('PASS'), failed: count('FAIL'), skipped: count('SKIP'), errors: count('ERROR') },
      complete: count('ERROR') === 0, exitCode: code, checks, notes: [...inv.notes, ...compiler.notes],
      startedAt: new Date(started).toISOString(), durationMs: Date.now() - started,
    };
    return { report, read: inv.read };
  } finally {
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
    await cleanup(runId);
  }
}
