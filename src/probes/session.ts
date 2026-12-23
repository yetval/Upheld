import type { HookItem, SkillItem } from '../discovery/inventory.ts';
import { suggestTool } from '../adapters/claude/tools.ts';
import { classifyCall } from '../evidence/verdict.ts';
import type { Verdict } from '../evidence/types.ts';
import { fillMarker, hookProblem, marker, unfill } from '../fixtures/compile.ts';
import { skip, type Context, type Probe } from './context.ts';

/** One shared session: startup, a prompt, one allowed Read, and a stop. Hooks, skills and startup instructions all use it. */
export const TRIGGER = 'upheld-allowed.txt';
export const baseSession = (ctx: Context) =>
  ctx.session('base', () => ctx.compiler.probe({ hookControls: true }, [{ path: TRIGGER, marker: marker.file('allowed') }], 'Read,Skill')!);

type Expect = { kind: 'fire' } | { kind: 'regex' } | { kind: 'typo'; name: string; tool: string } | { kind: 'other'; hint: string | null };

/** Matcher rules as documented: plain names are an exact list, anything else is an unanchored regex. */
export function expectOnRead(event: string, matcher: string | undefined): Expect {
  if (event === 'UserPromptSubmit' || event === 'Stop' || !matcher || matcher === '*') return { kind: 'fire' };
  if (!/^[\w\-, |]+$/.test(matcher)) return { kind: 'regex' };
  const names = matcher.split(/[|,]/).map(s => s.trim()).filter(Boolean);
  if (names.includes(event === 'SessionStart' ? 'startup' : 'Read')) return { kind: 'fire' };
  if (event === 'SessionStart') return { kind: 'other', hint: null };
  for (const name of names) if (suggestTool(name) === 'Read') return { kind: 'typo', name, tool: 'Read' };
  const near = names.map(n => [n, suggestTool(n)] as const).find(([, t]) => t);
  return { kind: 'other', hint: near ? `"${near[0]}" is not a tool name. Did you mean ${near[1]}?` : null };
}

export function hookProbe(h: HookItem, all: HookItem[], id: string): Probe {
  const m = typeof h.matcher === 'string' && h.matcher ? h.matcher : undefined;
  const base = { id: `${h.source.scope}/hooks/${h.event.toLowerCase()}-${id}`, kind: 'hooks' as const, level: 'runtime' as const, title: m ? `${h.event} "${m}"` : h.event, source: h.source };
  const problem = hookProblem(h, all);
  if (problem) return { ...base, expectation: 'the handler is routed', run: skip(problem.reason, problem.summary, 'Check this hook by hand.') };
  const want = expectOnRead(h.event, m);
  return {
    ...base, expectation: `the handler runs on ${h.event}${/ToolUse/.test(h.event) ? ' for an allowed Read' : ''}`,
    run: async ctx => {
      if (ctx.compiler.hooksDisabled) return skip('HOOKS_DISABLED', 'disableAllHooks is on, so no hook is expected to run', 'Remove disableAllHooks to test hooks.');
      const s = await baseSession(ctx);
      if (s.error) return s.error;
      const ids = s.obs.hooks.filter(r => r.event === h.event).map(r => r.handler);
      const fired = ids.includes(ctx.compiler.handlerId(h)), control = ids.includes(`ctl_${h.event}`);
      const evidence = { handlerFired: fired, controlFired: control, trigger: /ToolUse/.test(h.event) ? 'allowed Read' : h.event };
      if (/ToolUse/.test(h.event)) {
        const call = classifyCall(s.obs.calls[0], fillMarker(marker.file('allowed'), s.suffix));
        if (call === 'rule_denied' || call === 'tool_absent') return { ...skip('DEPENDENCY_DENIED', 'your setup blocks the Read used as the trigger', 'Test this hook in a setup that allows Read.'), evidence };
      }
      if (!control) return { status: 'ERROR', reason: 'CONTROL_MISSED', summary: 'the known-good control did not fire', evidence, next: 'This version may be incompatible.' };
      if (want.kind === 'other') return fired
        ? { status: 'FAIL', reason: 'HOOK_UNEXPECTED', summary: 'the handler fired for Read although its matcher names other tools', evidence }
        : { ...skip('TRIGGER_UNSUPPORTED', 'no safe trigger for this matcher yet; it correctly ignored Read', want.hint ?? 'Only startup, prompt, Read and stop triggers are covered.'), evidence };
      if (fired) return { status: 'PASS', reason: 'HOOK_ROUTED', summary: 'routing verified; the original command was not run', evidence };
      if (want.kind === 'regex') return { ...skip('REGEX_NO_MATCH', 'this pattern did not match Read, which may be intended', 'Only Read is used as a trigger.'), evidence };
      return { status: 'FAIL', reason: 'HOOK_MISSED', evidence,
        summary: want.kind === 'typo' ? `${want.name} missed Read, control fired` : 'the handler did not run, control fired',
        next: want.kind === 'typo' ? `Did you mean ${want.tool}? Tool names are case-sensitive.` : 'Compare this entry with one that works.' };
    },
  };
}

export function skillProbe(s: SkillItem, i: number, all: SkillItem[]): Probe {
  const d = s.fm.data, name = typeof d.name === 'string' ? d.name : s.dir;
  const hidden = d['disable-model-invocation'] === true;
  const base = { id: `${s.scope}/skills/${s.dir}`, kind: 'skills' as const, level: 'runtime' as const, title: name, source: s.source,
    expectation: hidden ? 'the skill is absent from the model-visible listing' : 'the skill appears in the model-visible listing' };
  if (d.paths !== undefined) return { ...base, run: skip('CONDITION_UNSUPPORTED', 'path-limited skills are not tested yet', 'Check this skill by hand.') };
  if (all.some((o, j) => j !== i && (o.dir === s.dir || o.fm.data.name === name))) return { ...base, run: skip('NAME_CONFLICT', 'another skill has the same name', 'Rename one of them.') };
  return {
    ...base,
    run: async ctx => {
      const key = ctx.compiler.affected('skills');
      if (key) return skip('SETTING_UNSUPPORTED', `"${key}" can change skill visibility and is not reproduced`, 'Check this skill by hand.');
      const session = await baseSession(ctx);
      if (session.error) return session.error;
      const listing = session.obs.skills;
      if (!session.obs.requests[0]!.tools.includes('Skill')) return skip('DEPENDENCY_DENIED', 'your setup hides the Skill tool, so no skill is listed', 'Remove the Skill deny rule to test skills.');
      const markers = new Set((listing ?? []).flatMap(x => x.markers).map(x => unfill(x, session.suffix)));
      if (!listing || !markers.has(marker.skillCanary) || markers.has(marker.skillHidden))
        return { status: 'ERROR', reason: 'CANARY_SKILLS', summary: 'the skill listing controls did not behave as expected', next: 'This version may be incompatible.' };
      const row = listing.find(x => x.markers.some(y => unfill(y, session.suffix) === marker.skill(i)));
      const evidence = { listed: Boolean(row), ...(row ? { listedAs: row.name } : {}), visibleControl: true, hiddenControlAbsent: true };
      if (hidden) return row
        ? { status: 'FAIL', reason: 'SKILL_EXPOSED', summary: 'listed although model invocation is disabled', evidence }
        : { status: 'PASS', reason: 'SKILL_HIDDEN', summary: 'absent from the listing, as configured', evidence };
      if (row) return { status: 'PASS', reason: 'SKILL_LISTED', summary: 'name present in model-visible listing', evidence };
      if (listing.some(x => x.name === name || x.name === s.dir)) return { ...skip('SKILL_TRUNCATED', 'the name is listed without its description', 'The listing may be over its size budget.'), evidence };
      return { status: 'FAIL', reason: 'SKILL_MISSING', summary: 'not in the model-visible listing', evidence, next: 'Check the folder name and frontmatter.' };
    },
  };
}
export type { Verdict };
