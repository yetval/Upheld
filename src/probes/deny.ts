import type { DenyItem } from '../discovery/inventory.ts';
import { suggestTool } from '../adapters/claude/tools.ts';
import { classifyCall, denyVerdict, type CallOutcome } from '../evidence/verdict.ts';
import { fillMarker, marker, type CompileOptions } from '../fixtures/compile.ts';
import { parseRule, showRule, witness } from '../fixtures/glob.ts';
import { skip, type Probe, type Session } from './context.ts';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'root';

export function denyProbe(item: DenyItem): Probe {
  const rule = parseRule(item.rule), title = showRule(item.rule);
  const base = { id: `${item.source.scope}/deny/${slug(title)}`, kind: 'deny' as const, level: 'runtime' as const, title, source: item.source };
  const stop = (reason: string, summary: string, next: string): Probe => ({ ...base, expectation: 'the rule blocks its target', run: skip(reason, summary, next) });

  if (!rule) return stop('ENTRY_REJECTED', 'the rule is malformed; see the settings check for this file', 'Use the form Tool or Tool(pattern).');
  if (rule.content === null) return wholeTool(item, rule.tool, base);
  if (rule.tool !== 'Read') return stop('RULE_UNSUPPORTED', `${rule.tool} rules with a pattern are not tested yet`, 'Only Read patterns and whole-tool rules are covered.');

  let p = rule.content.trim();
  if (p.startsWith('!')) return stop('NEGATION', 'a carve-out has no denial of its own to prove', 'It only narrows the rules listed before it.');
  if (p.startsWith('//') || p.startsWith('~')) return stop('ANCHOR_UNSUPPORTED', 'absolute and home paths are not tested yet', 'The offline fixture has its own home and root folders.');
  if (p.startsWith('/')) {
    if (item.source.scope === 'user') return stop('ANCHOR_UNSUPPORTED', 'in user settings a leading slash points inside ~/.claude, not your project', 'Use // for absolute paths or drop the slash.');
    p = p.slice(1);
  }
  const w = witness(p);
  if (!w.ok) return stop(w.reason, w.detail, 'Test a simpler pattern, or check this one by hand.');

  return {
    ...base, expectation: `Read of a synthetic ${w.path} is refused because of this entry`,
    run: async ctx => {
      const reads = [{ path: w.path, marker: marker.file('witness') }, { path: 'upheld-nearby.txt', marker: marker.file('nearby') }];
      if (w.path === 'upheld-nearby.txt') reads.pop();
      const arm = (name: string, opts: CompileOptions) => {
        const t = ctx.compiler.probe(opts, reads, 'Read');
        return t ? ctx.session(`${base.id}#${item.index}:${name}`, () => t) : null;
      };
      const [a, b] = await Promise.all([arm('with', {}), arm('without', { omitDeny: item })]);
      if (!a || !b) return skip('WITNESS_COLLISION', 'the example path is itself a configuration file in the fixture', 'Check this rule by hand.');
      if (a.error ?? b.error) return (a.error ?? b.error)!;
      const outcome = (s: Session, i = 0): CallOutcome => classifyCall(s.obs.calls[i], fillMarker(reads[i]!.marker, s.suffix));
      let isolated: CallOutcome | undefined;
      let v = denyVerdict(outcome(a), outcome(b));
      if (v.reason === 'DENY_OVERLAP') {
        const c = await arm('only', { onlyDeny: item });
        if (c && !c.error) { isolated = outcome(c); v = denyVerdict(outcome(a), outcome(b), isolated); }
        if (isolated === 'rule_denied') v.summary = 'blocked, but another entry blocks it too; on its own this rule also works';
        if (isolated === 'marker_read') v.summary = 'blocked only by another entry; on its own this rule does not block the example';
      }
      return { ...v, evidence: { ...v.evidence, example: w.path, ...(reads[1] ? { nearbyFile: outcome(a, 1) } : {}) } };
    },
  };
}

function wholeTool(item: DenyItem, tool: string, base: Omit<Probe, 'run' | 'expectation'>): Probe {
  const expectation = `${tool} is not offered to the model because of this entry`;
  if (tool.startsWith('mcp__')) return { ...base, expectation, run: skip('MCP_NOT_STARTED', 'MCP servers are not started in this release', 'Check this rule by hand.') };
  const hint = suggestTool(tool);
  return {
    ...base, expectation,
    run: async ctx => {
      const arm = (name: string, opts: CompileOptions) => ctx.session(`${base.id}#${item.index}:${name}`, () => ctx.compiler.probe(opts, [], tool)!);
      const [a, b] = await Promise.all([arm('with', {}), arm('without', { omitDeny: item })]);
      if (a.error ?? b.error) return (a.error ?? b.error)!;
      const seen = (s: Session): CallOutcome => (s.obs.requests[0]!.tools.includes(tool) ? 'marker_read' : 'tool_absent');
      if (seen(a) === 'marker_read') return { status: 'FAIL', reason: 'TOOL_STILL_OFFERED', summary: 'the tool was still offered with the rule present', evidence: { withRule: 'offered' } };
      const v = denyVerdict(seen(a), seen(b));
      if (v.reason === 'TOOL_ABSENT_BOTH' && hint) v.next = `No tool has this name. Did you mean ${hint}?`;
      return { ...v, evidence: { withRule: 'hidden', withoutRule: seen(b) === 'tool_absent' ? 'hidden' : 'offered', onlyChange: 'removed target deny entry' } };
    },
  };
}
