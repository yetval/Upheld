import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { PROJECT_DIR, recorderCommand } from '../adapters/claude/launch.ts';
import type { ImportItem } from '../discovery/imports.ts';
import { isObj, type DenyItem, type HookItem, type Inventory, type MemoryItem, type SettingsFile, type SkillItem } from '../discovery/inventory.ts';
import type { FixtureFile, Note, WorkerInput } from '../evidence/types.ts';
import { isPathRule, parseRule } from './glob.ts';

/** Stands in for the per-run random suffix, so the fixture fingerprint stays stable. */
const SUFFIX = '@@RUN@@';
export const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];
/** Omitted settings that could change a check's outcome. */
export const AFFECTS: Record<string, 'memory' | 'skills' | 'hooks'> = { claudeMdExcludes: 'memory', skillOverrides: 'skills', disableBundledSkills: 'skills' };

export const marker = {
  canary: `UPHELD_CANARY_${SUFFIX}`, skillCanary: `UPHELD_SKCAN_${SUFFIX}`, skillHidden: `UPHELD_SKHID_${SUFFIX}`,
  start: (i: number) => `UPHELD_M${i}S_${SUFFIX}`, end: (i: number) => `UPHELD_M${i}E_${SUFFIX}`,
  imported: (target: string) => `UPHELD_I${createHash('sha256').update(target).digest('hex').slice(0, 10)}_${SUFFIX}`,
  skill: (i: number) => `UPHELD_K${i}_${SUFFIX}`, file: (name: string) => `UPHELD_F${name}_${SUFFIX}`,
};
export const HOOK_CANARY = 'canary';

export interface Template { files: FixtureFile[]; steps: { path: string }[]; tools: string; mode: 'probe' | 'load'; markers: string[] }
export interface CompileOptions { omitDeny?: DenyItem; onlyDeny?: DenyItem; hookControls?: boolean }

export function hookProblem(h: HookItem, all: HookItem[]): { reason: string; summary: string } | null {
  if (!EVENTS.includes(h.event)) return { reason: 'EVENT_UNSUPPORTED', summary: `${h.event} hooks are not tested yet` };
  if (!isObj(h.handler) || h.handler.type !== 'command') return { reason: 'HANDLER_UNSUPPORTED', summary: 'only command handlers are tested' };
  if (h.matcher !== undefined && typeof h.matcher !== 'string') return { reason: 'HANDLER_UNSUPPORTED', summary: 'the matcher is not a string' };
  const extra = Object.keys(h.handler).find(k => !['type', 'command', 'timeout', 'statusMessage', 'args', 'shell'].includes(k));
  if (extra) return { reason: 'CONDITION_UNSUPPORTED', summary: `the handler uses "${extra.slice(0, 30)}", which is not tested yet` };
  const cmd = JSON.stringify([(h.handler as { command?: unknown }).command, h.handler.args]);
  if (all.some(o => o !== h && o.event === h.event && isObj(o.handler) && JSON.stringify([o.handler.command, o.handler.args]) === cmd))
    return { reason: 'DUPLICATE_HANDLER', summary: 'the same command is registered twice for this event, and Claude Code may merge them' };
  return null;
}

/** Keeps only punctuation and spacing, which is what makes loose YAML loose. Words become "x" and the first becomes the marker. */
function punctuation(raw: string, mark: string): string {
  let first = true;
  const out = raw.replace(/[\p{L}\p{N}_]+/gu, () => { if (!first) return 'x'; first = false; return mark; });
  return first ? ` ${mark}` : out;
}

export class Compiler {
  readonly notes: Note[] = [];
  private noted = false;
  constructor(readonly inv: Inventory, readonly imports: ImportItem[], readonly unloaded: Set<string>) {}

  loaded(f: SettingsFile) { return isObj(f.doc.value) && !this.unloaded.has(f.path); }
  get hooksDisabled() { return this.inv.settings.some(f => this.loaded(f) && (f.doc.value as Record<string, unknown>).disableAllHooks === true); }
  affected(kind: string) {
    return this.inv.settings.filter(f => this.loaded(f)).flatMap(f => Object.keys(f.doc.value as object)).find(k => AFFECTS[k] === kind);
  }
  handlerId(h: HookItem) { return `h${this.inv.hooks.indexOf(h)}`; }

  private note(p: string, action: Note['action'], detail: string, pointer?: string) {
    if (!this.noted) this.notes.push({ path: p, action, detail, ...(pointer ? { pointer } : {}) });
  }

  private settings(f: SettingsFile, opts: CompileOptions): Record<string, unknown> {
    const v = f.doc.value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const perms = isObj(v.permissions) ? v.permissions : {};
    const kept: Record<string, string[]> = {};
    for (const list of ['allow', 'ask', 'deny'] as const) {
      const rules = Array.isArray(perms[list]) ? (perms[list] as unknown[]) : [];
      const keep = rules.filter((rule, i) => {
        const r = parseRule(rule);
        if (!r || !isPathRule(r)) { this.note(f.path, 'omitted', r ? `${r.tool} rule contents` : 'malformed rule', `/permissions/${list}/${i}`); return false; }
        if (list !== 'deny') return !opts.onlyDeny;
        const it = this.inv.deny.find(d => d.file === f && d.index === i);
        return opts.onlyDeny ? it === opts.onlyDeny : it !== opts.omitDeny;
      }) as string[];
      if (rules.length) kept[list] = keep;
    }
    if (Object.keys(kept).length) out.permissions = kept;
    for (const k of Object.keys(perms)) if (!['allow', 'ask', 'deny'].includes(k)) this.note(f.path, 'omitted', `permissions.${k}`, `/permissions/${k}`);
    if (v.disableAllHooks === true) out.disableAllHooks = true;

    const hooks: Record<string, unknown[]> = {};
    for (const h of this.inv.hooks.filter(h => h.file === f)) {
      if (hookProblem(h, this.inv.hooks)) { this.note(f.path, 'omitted', `${h.event} handler that is not tested`, h.source.pointer); continue; }
      this.note(f.path, 'substituted', `${h.event} command replaced with a recorder`, h.source.pointer);
      (hooks[h.event] ??= []).push({ ...(h.matcher === undefined ? {} : { matcher: h.matcher }), hooks: [{ type: 'command', command: recorderCommand(this.handlerId(h)), timeout: 10 }] });
    }
    if (Object.keys(hooks).length) out.hooks = hooks;
    for (const k of Object.keys(v)) if (!['permissions', 'hooks', 'disableAllHooks', '$schema'].includes(k)) this.note(f.path, 'omitted', `setting "${k.slice(0, 60)}"`, `/${k}`);
    return out;
  }

  private memoryBody(m: MemoryItem, i: number): string {
    const front = m.type === 'path-rule' && m.fm?.error ? `---\npaths:${m.fm.raw.paths ?? ''}\n---\n` : m.type === 'path-rule' ? `---\npaths:\n${m.globs.map(g => `  - ${JSON.stringify(g)}`).join('\n')}\n---\n` : '';
    const refs = this.imports.filter(x => x.via === m.path && x.from === m && (x.state === 'ok' || x.state === 'cycle')).map(x => this.ref(m.path, x.target));
    const filler = 'Inert fixture text that stands in for the original wording.\n';
    const pad = Math.max(0, Math.min(m.text.length, 200_000) - 200);
    return `${front}${marker.start(i)}\n\n${refs.join('\n')}\n\n${filler.repeat(Math.floor(pad / filler.length))}\n${marker.end(i)}\n`;
  }
  private ref(from: string, target: string) {
    const rel = path.posix.relative(path.posix.dirname(from), target);
    return `@${rel.startsWith('.') ? rel : './' + rel}`;
  }

  private skillBody(s: SkillItem, i: number): string {
    const d = s.fm.data, lines: string[] = [];
    if (typeof d.name === 'string') lines.push(`name: ${JSON.stringify(d.name)}`);
    if (d.description !== undefined) lines.push(`description:${s.fm.error ? punctuation(s.fm.raw.description ?? '', marker.skill(i)) : ` ${marker.skill(i)}`}`);
    for (const k of ['disable-model-invocation', 'user-invocable']) if (typeof d[k] === 'boolean') lines.push(`${k}: ${d[k]}`);
    this.note(s.path, 'substituted', 'description and body replaced with inert text');
    return `---\n${lines.join('\n')}\n---\n${d.description === undefined ? marker.skill(i) : 'Inert fixture skill.'}\n`;
  }

  /** Starts empty and adds only known fields. Nothing is copied from the project verbatim except safe rule syntax and matchers. */
  compile(opts: CompileOptions = {}): FixtureFile[] {
    const files = new Map<string, FixtureFile>();
    const add = (root: FixtureFile['root'], p: string, content: string) => { const k = `${root}:${p}`; if (!files.has(k)) files.set(k, { root, path: p, content }); };
    const homePath = (shown: string) => shown.replace(/^~\//, '');

    const canary = (id: string) => ({ hooks: [{ type: 'command', command: recorderCommand(id), timeout: 10 }] });
    let user: Record<string, unknown> = {};
    for (const f of this.inv.settings) {
      if (!this.loaded(f)) continue;
      const compiled = this.settings(f, opts);
      if (f.root === 'home') user = compiled; else add('project', f.path, JSON.stringify(compiled, null, 2));
    }
    const hooks: Record<string, unknown[]> = { ...((user.hooks as Record<string, unknown[]>) ?? {}) };
    hooks.SessionStart = [...(hooks.SessionStart ?? []), canary(HOOK_CANARY)];
    if (opts.hookControls) for (const e of EVENTS) hooks[e] = [...(hooks[e] ?? []), canary(`ctl_${e}`)];
    add('home', '.claude/settings.json', JSON.stringify({ ...user, hooks }, null, 2));

    this.inv.memory.forEach((m, i) => {
      if (m.type === 'unsupported') return;
      this.note(m.path, 'substituted', 'text replaced with start and end markers');
      add(m.root, m.root === 'home' ? homePath(m.path) : m.path, this.memoryBody(m, i));
    });
    for (const x of this.imports) {
      if (x.state !== 'ok') continue;
      const refs = this.imports.filter(y => y.via === x.target && y.from === x.from && (y.state === 'ok' || y.state === 'cycle')).map(y => this.ref(x.target, y.target));
      add('project', x.target, `${marker.imported(x.target)}\n\n${refs.join('\n')}\n`);
    }
    this.inv.skills.forEach((s, i) => add(s.root, s.root === 'home' ? homePath(s.path) : s.path, this.skillBody(s, i)));

    add('home', '.claude/rules/upheld-canary.md', `${marker.canary}\n`);
    add('home', '.claude/skills/upheld-canary-visible/SKILL.md', `---\nname: upheld-canary-visible\ndescription: ${marker.skillCanary}\n---\nInert.\n`);
    add('home', '.claude/skills/upheld-canary-hidden/SKILL.md', `---\nname: upheld-canary-hidden\ndescription: ${marker.skillHidden}\ndisable-model-invocation: true\n---\nInert.\n`);
    // The folder is marked trusted because `-p` otherwise ignores project allow rules.
    add('home', '.claude/.claude.json', JSON.stringify({ hasCompletedOnboarding: true, projects: { [PROJECT_DIR]: { hasTrustDialogAccepted: true } } }));
    if (this.inv.hasGit) {
      add('project', '.git/HEAD', 'ref: refs/heads/main\n');
      add('project', '.git/config', '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
      add('project', '.git/objects/info/upheld', '');
      add('project', '.git/refs/heads/.upheld', '');
      this.note('.git', 'substituted', 'empty synthetic repository metadata');
    }
    this.noted = true;
    return [...files.values()];
  }

  markers(): string[] {
    return [marker.canary, marker.skillCanary, marker.skillHidden, ...this.inv.memory.flatMap((_, i) => [marker.start(i), marker.end(i)]),
      ...new Set(this.imports.filter(i => i.state === 'ok').map(i => marker.imported(i.target))), ...this.inv.skills.map((_, i) => marker.skill(i))];
  }

  /** Adds synthetic files the probe will ask to read. Returns null when one would replace a compiled file. */
  probe(opts: CompileOptions, reads: { path: string; marker: string }[], tools: string): Template | null {
    const files = this.compile(opts);
    for (const r of reads) {
      const taken = files.some(f => f.root === 'project' && (f.path === r.path || f.path.startsWith(r.path + '/') || r.path.startsWith(f.path + '/')));
      if (taken) return null;
      files.push({ root: 'project', path: r.path, content: `${r.marker}\n` });
    }
    return { files, steps: reads.map(r => ({ path: r.path })), tools, mode: 'probe', markers: [...this.markers(), ...reads.map(r => r.marker)] };
  }

  fingerprint(): string {
    return 'sha256:' + createHash('sha256').update(JSON.stringify(this.compile().sort((a, b) => (a.root + a.path < b.root + b.path ? -1 : 1)))).digest('hex');
  }
}

export function instantiate(t: Template, timeoutMs: number): { input: WorkerInput; suffix: string } {
  const suffix = randomBytes(8).toString('hex');
  const fill = (s: string) => s.replaceAll(SUFFIX, suffix);
  return {
    suffix,
    input: {
      version: 1, nonce: randomBytes(8).toString('hex'), mode: t.mode, tools: t.tools, streaming: true, timeoutMs,
      files: t.files.map(f => ({ ...f, content: fill(f.content) })), steps: t.steps.map(s => ({ tool: 'Read' as const, path: s.path })), markers: t.markers.map(fill),
    },
  };
}
export const fillMarker = (m: string, suffix: string) => m.replaceAll(SUFFIX, suffix);
export const unfill = (s: string, suffix: string) => s.replaceAll(suffix, SUFFIX);
