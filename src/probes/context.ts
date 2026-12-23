import type { Check, Observation, Verdict } from '../evidence/types.ts';
import type { ImportItem } from '../discovery/imports.ts';
import type { Inventory } from '../discovery/inventory.ts';
import { health } from '../evidence/verdict.ts';
import { fillMarker, HOOK_CANARY, instantiate, marker, type Compiler, type Template } from '../fixtures/compile.ts';

export interface Session { obs: Observation; suffix: string; error: Verdict | null; has(request: number, m: string): boolean }
export interface Probe extends Pick<Check, 'id' | 'kind' | 'level' | 'title' | 'source' | 'expectation'> { run: Verdict | ((ctx: Context) => Promise<Verdict>) }
export type Execute = (input: ReturnType<typeof instantiate>['input']) => Promise<Observation>;

export class Context {
  private sessions = new Map<string, Promise<Session>>();
  observedVersion: string | null = null;
  constructor(readonly inv: Inventory, readonly imports: ImportItem[], readonly compiler: Compiler, private execute: Execute,
    private opts: { timeoutMs: number; version: string }) {}

  /** Sessions with the same key share one container run. */
  session(key: string, build: () => Template): Promise<Session> {
    let s = this.sessions.get(key);
    if (!s) this.sessions.set(key, (s = this.start(build())));
    return s;
  }

  private async start(template: Template): Promise<Session> {
    const { input, suffix } = instantiate(template, this.opts.timeoutMs);
    const obs = await this.execute(input);
    this.observedVersion ??= obs.cliVersion;
    const error = template.mode === 'load'
      ? (obs.timedOut || obs.exitCode !== 0 ? { status: 'ERROR' as const, reason: 'LOAD_RUN_FAILED', summary: 'the settings load run did not complete' } : null)
      : health(obs, { expectVersion: this.opts.version, instructionCanary: fillMarker(marker.canary, suffix), hookCanary: this.compiler.hooksDisabled ? null : HOOK_CANARY });
    return { obs, suffix, error, has: (r, m) => obs.requests[r]?.markers.includes(fillMarker(m, suffix)) ?? false };
  }
}

export const skip = (reason: string, summary: string, next: string): Verdict => ({ status: 'SKIP', reason, summary, next });
