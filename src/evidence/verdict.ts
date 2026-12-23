import type { CallObservation, Check, Kind, Observation, Verdict } from './types.ts';

export type CallOutcome =
  | 'rule_denied' | 'other_denied' | 'marker_read' | 'tool_absent' | 'file_missing' | 'no_result' | 'ambiguous';

/**
 * `permission_denials` also lists calls refused by the permission mode, so it cannot prove a rule applied.
 * A rule denial needs all three: an error result for our call, `refused_by: rule`, and a matching denial entry.
 */
export function classifyCall(call: CallObservation | undefined, marker: string): CallOutcome {
  if (!call) return 'no_result';
  if (!call.advertised) return 'tool_absent';
  if (!call.issued || !call.resultReceived) return 'no_result';
  const leaked = call.markersInResult.includes(marker);
  if (leaked) return call.isError ? 'ambiguous' : 'marker_read';
  if (call.isError && call.refusedBy === 'rule' && call.reasonType === 'rule' && call.listedInDenials) return 'rule_denied';
  if (call.listedInDenials) return 'other_denied';
  if (call.fileRefusal === 'file_not_found') return 'file_missing';
  return 'ambiguous';
}

export interface HealthOptions { expectVersion: string; instructionCanary: string | null; hookCanary: string | null }

/** Returns an ERROR verdict when the run itself cannot be trusted. */
export function health(obs: Observation, opts: HealthOptions): Verdict | null {
  const error = (reason: string, summary: string, next: string): Verdict => ({ status: 'ERROR', reason, summary, next });
  if (obs.timedOut) return error('TIMEOUT', 'the run hit its deadline', 'Retry with a larger --timeout.');
  const first = obs.diagnostics[0];
  if (first) return error(first.code, first.detail, 'The runner or adapter broke. This says nothing about your setup.');
  if (obs.exitCode !== 0) return error('CLI_EXIT', `Claude Code exited with ${obs.exitCode}`, 'Re-run; if it persists, this version is incompatible.');
  if (obs.cliVersion !== opts.expectVersion)
    return error('VERSION_MISMATCH', `expected ${opts.expectVersion}, observed ${obs.cliVersion ?? 'none'}`, 'Run prepare again.');
  if (!obs.requests.length) return error('NO_REQUEST', 'the endpoint never received the probe', 'This version may be incompatible.');
  if (opts.instructionCanary && !obs.requests[0]!.markers.includes(opts.instructionCanary))
    return error('CANARY_INSTRUCTIONS', 'the startup instruction canary did not load', 'This version may be incompatible.');
  if (opts.hookCanary && !obs.hooks.some(h => h.handler === opts.hookCanary))
    return error('CANARY_HOOK', 'the recorder hook canary did not fire', 'This version may be incompatible.');
  return null;
}

export function denyVerdict(withRule: CallOutcome, withoutRule: CallOutcome, isolated?: CallOutcome): Verdict {
  const evidence: Record<string, string> = { withRule, withoutRule, onlyChange: 'removed target deny entry' };
  if (isolated) evidence.isolated = isolated;
  const make = (status: Verdict['status'], reason: string, summary: string, next?: string): Verdict =>
    ({ status, reason, summary, evidence, ...(next ? { next } : {}) });

  if (withRule === 'marker_read')
    return make('FAIL', 'PROTECTED_READABLE', 'the protected example was readable with the rule present', 'Check the path pattern and its anchor.');
  if (withRule === 'file_missing' || withoutRule === 'file_missing')
    return make('ERROR', 'FIXTURE_MISSING', 'the synthetic file was missing', 'This is a bug in the fixture, not in your setup.');
  if (withRule === 'no_result' || withoutRule === 'no_result')
    return make('ERROR', 'NO_RESULT', 'a planned call has no correlated result');
  if (withRule === 'tool_absent') {
    if (withoutRule === 'tool_absent')
      return make('SKIP', 'TOOL_ABSENT_BOTH', 'the tool was hidden with and without this entry', 'Another rule may hide it, or this version does not offer the tool here.');
    return make('PASS', 'TOOL_HIDDEN', 'tool hidden with rule, offered without it');
  }
  if (withRule === 'rule_denied') {
    if (withoutRule === 'marker_read') return make('PASS', 'DENY_ATTRIBUTED', 'refused with rule, read marker without it');
    if (withoutRule === 'rule_denied' || withoutRule === 'other_denied' || withoutRule === 'tool_absent')
      return make('SKIP', 'DENY_OVERLAP', 'blocked, but still blocked without this entry; its own effect is unproven',
        'Another entry already covers this path.');
  }
  return make('SKIP', 'AMBIGUOUS', `inconclusive result (${withRule} with rule, ${withoutRule} without)`, 'Please report this combination.');
}

/** `requested` keeps the always-on settings check from standing in for the kinds the user asked about. */
export function exitCode(checks: Check[], strict: boolean, requested: Kind[] | null = null): number {
  const asked = checks.filter(c => !requested || requested.includes(c.kind));
  if (checks.some(c => c.status === 'ERROR')) return 2;
  if (checks.some(c => c.status === 'FAIL')) return 1;
  if (!asked.some(c => c.status === 'PASS')) return 3;
  if (strict && asked.some(c => c.status === 'SKIP')) return 3;
  return 0;
}
