import type { SettingsFile } from '../discovery/inventory.ts';
import { isObj } from '../discovery/inventory.ts';
import type { SettingsIssue, Verdict } from '../evidence/types.ts';
import { CONFIG_DIR, PROJECT_DIR } from '../adapters/claude/launch.ts';
import { issueIsReal, shapeSettings } from '../fixtures/shape.ts';
import type { Template } from '../fixtures/compile.ts';
import type { Context, Probe } from './context.ts';

const inWorker = (f: SettingsFile) => (f.root === 'home' ? `${CONFIG_DIR}/settings.json` : `${PROJECT_DIR}/${f.path}`);

/** Asks the real CLI which settings it accepts. Runs first, because a rejected file makes every check from it meaningless. */
export async function loadSettings(files: SettingsFile[], ctx: Context): Promise<Map<SettingsFile, Verdict>> {
  const out = new Map<SettingsFile, Verdict>();
  const parsed = files.filter(f => {
    if (!f.doc.error && isObj(f.doc.value)) return true;
    out.set(f, {
      status: 'FAIL', reason: 'SETTINGS_INVALID_JSON', next: 'Fix the JSON. Comments and trailing commas are not allowed.',
      summary: f.doc.error ? `invalid JSON near line ${f.doc.error.line}, so nothing in this file is in effect` : 'the file is not a JSON object, so nothing in it is in effect',
    });
    return false;
  });
  if (!parsed.length) return out;
  const shapes = new Map(parsed.map(f => [f, shapeSettings(f.doc.value as Record<string, unknown>)]));
  const template: Template = {
    files: [...parsed.map(f => ({ root: f.root, path: f.root === 'home' ? '.claude/settings.json' : f.path, content: JSON.stringify(shapes.get(f)!.shaped, null, 2) })),
      { root: 'home' as const, path: '.claude/.claude.json', content: JSON.stringify({ hasCompletedOnboarding: true, projects: { [PROJECT_DIR]: { hasTrustDialogAccepted: true } } }) }],
    steps: [], tools: 'Read', mode: 'load', markers: [],
  };
  const { obs, error } = await ctx.session('settings-load', () => template);
  for (const f of parsed) {
    if (error) { out.set(f, error); continue; }
    const mine = obs.settingsIssues.filter(i => i.file === inWorker(f));
    out.set(f, judge(mine.filter(i => issueIsReal(i.pointer, i.message)), mine.length, shapes.get(f)!.unchecked));
  }
  return out;
}

function judge(real: SettingsIssue[], total: number, unchecked: string[]): Verdict {
  const evidence = { issues: real.map(i => `${i.pointer || 'file'}: ${i.message}`), ...(unchecked.length ? { notChecked: unchecked } : {}) };
  const where = (i: SettingsIssue) => i.pointer || 'the file';
  const fatal = real.find(i => i.severity === 'file');
  if (fatal) return { status: 'FAIL', reason: 'SETTINGS_NOT_LOADED', evidence, summary: `Claude Code dropped this whole file because of ${where(fatal)}, including its deny rules and hooks`, next: 'Fix that entry. Nothing else in the file applies until then.' };
  if (real.length) return { status: 'FAIL', reason: 'SETTINGS_ENTRY_SKIPPED', evidence, summary: `Claude Code ignored ${where(real[0]!)}${real.length > 1 ? ` and ${real.length - 1} more` : ''}; the rest of the file loaded`, next: 'Fix or remove the ignored entry.' };
  if (total) return { status: 'SKIP', reason: 'SETTINGS_UNVERIFIED', evidence, summary: 'a value that was replaced for safety could not be checked', next: 'Run `claude doctor` in this project.' };
  return { status: 'PASS', reason: 'SETTINGS_LOADED', evidence, summary: `accepted by Claude Code${unchecked.length ? `; ${unchecked.length} omitted key${unchecked.length > 1 ? 's' : ''} not checked` : ''}` };
}

export const settingsProbe = (f: SettingsFile, verdict: Verdict): Probe => ({
  id: `${f.scope}/settings/${f.path.split('/').at(-1)}`, kind: 'settings', level: verdict.reason === 'SETTINGS_INVALID_JSON' ? 'static' : 'runtime', title: f.path,
  source: { scope: f.scope, path: f.path, line: f.doc.error?.line ?? 1 }, expectation: 'Claude Code accepts every entry in this file', run: verdict,
});
