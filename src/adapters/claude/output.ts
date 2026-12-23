import type { CallObservation, Diagnostic, SettingsIssue } from '../../evidence/types.ts';

type Json = Record<string, any>;

/** Reads the CLI's newline-delimited JSON and attaches structured denial provenance to planned calls. */
export function readStream(stdout: string, calls: CallObservation[]): { cliVersion: string | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  let cliVersion: string | null = null;
  let sawResult = false;
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    let e: Json;
    try { e = JSON.parse(line); } catch { diagnostics.push({ code: 'STDOUT_NOT_JSON', detail: 'the CLI printed a line that is not JSON' }); continue; }
    if (e.type === 'system' && e.subtype === 'init') cliVersion = str(e.claude_code_version);
    for (const meta of Array.isArray(e.tool_result_meta) ? e.tool_result_meta : []) {
      const call = calls.find(c => c.id === meta?.id);
      if (!call) continue;
      call.refusedBy = str(meta.refused_by);
      call.reasonType = str(meta.permission_decision?.reason_type);
      call.fileRefusal = str(meta.file_refusal?.reason);
    }
    if (e.type === 'result') {
      sawResult = true;
      for (const d of Array.isArray(e.permission_denials) ? e.permission_denials : []) {
        const call = calls.find(c => c.id === d?.tool_use_id && c.tool === d?.tool_name);
        if (call) call.listedInDenials = true;
      }
      if (e.is_error) diagnostics.push({ code: 'CLI_ERROR_RESULT', detail: `the CLI reported ${String(e.terminal_reason ?? e.subtype).slice(0, 60)}` });
    }
  }
  if (!sawResult) diagnostics.push({ code: 'NO_CLI_RESULT', detail: 'the CLI ended without a result message' });
  return { cliVersion, diagnostics };
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, 100) : null);

/**
 * `-p` prints dropped settings only with text output; under stream-json it stays silent. Hence the separate load run.
 */
export function readSettingsIssues(stderr: string): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  let severity: SettingsIssue['severity'] | null = null;
  for (const line of stderr.split('\n')) {
    if (/^These settings did not load/.test(line)) severity = 'file';
    else if (/^These settings entries were skipped/.test(line)) severity = 'entry';
    else if (!line.startsWith('  ')) severity = null;
    else if (severity) {
      const m = /^ {2}(\/.+?\.json)(?: \(([^)]*)\))?: (.*)$/.exec(line);
      if (m) issues.push({ severity, file: m[1]!, pointer: m[2] ?? '', message: m[3]!.slice(0, 600) });
    }
  }
  return issues;
}
