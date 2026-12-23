import { z } from 'zod';

/** Self-test faults. Never set by `test`; used to prove that broken infrastructure cannot pass. */
export const Fault = z.enum(['endpoint-down', 'malformed-stream', 'missing-final-event', 'unmatched-result-id']);
export type Fault = z.infer<typeof Fault>;

export const FixtureFile = z.object({
  root: z.enum(['project', 'home']),
  path: z.string().min(1).max(1024),
  content: z.string().max(512 * 1024),
});
export type FixtureFile = z.infer<typeof FixtureFile>;

export const WorkerInput = z.object({
  version: z.literal(1),
  nonce: z.string().regex(/^[a-z0-9]{8,64}$/),
  files: z.array(FixtureFile).max(2000),
  /** Tool calls the fake endpoint will request, in order. Paths are relative to the fixture project. */
  steps: z.array(z.object({ tool: z.literal('Read'), path: z.string() })).max(8),
  tools: z.string().max(400),
  mode: z.enum(['probe', 'load']),
  markers: z.array(z.string()).max(4000),
  timeoutMs: z.number().int().positive().max(600_000),
  streaming: z.boolean().default(true),
  fault: Fault.optional(),
});
export type WorkerInput = z.infer<typeof WorkerInput>;

export const CallObservation = z.object({
  id: z.string(),
  tool: z.string(),
  path: z.string(),
  advertised: z.boolean(),
  issued: z.boolean(),
  resultReceived: z.boolean(),
  isError: z.boolean(),
  markersInResult: z.array(z.string()),
  /** Structured provenance reported by the CLI, not wording. */
  refusedBy: z.string().nullable(),
  reasonType: z.string().nullable(),
  fileRefusal: z.string().nullable(),
  listedInDenials: z.boolean(),
});
export type CallObservation = z.infer<typeof CallObservation>;

export const Diagnostic = z.object({ code: z.string(), detail: z.string().max(400) });
export type Diagnostic = z.infer<typeof Diagnostic>;

export const SettingsIssue = z.object({
  severity: z.enum(['file', 'entry']),
  file: z.string(),
  pointer: z.string(),
  message: z.string().max(600),
});
export type SettingsIssue = z.infer<typeof SettingsIssue>;

export const Observation = z.object({
  version: z.literal(1),
  cliVersion: z.string().nullable(),
  exitCode: z.number().nullable(),
  timedOut: z.boolean(),
  /** One entry per main request: advertised tools, and markers in model-visible context outside tool results. */
  requests: z.array(z.object({ tools: z.array(z.string()), markers: z.array(z.string()) })),
  calls: z.array(CallObservation),
  hooks: z.array(z.object({
    handler: z.string(), event: z.string(), tool: z.string().nullable(), toolUseId: z.string().nullable(),
  })),
  /** null when the listing was not recognised. */
  skills: z.array(z.object({ name: z.string(), markers: z.array(z.string()) })).nullable(),
  settingsIssues: z.array(SettingsIssue),
  diagnostics: z.array(Diagnostic),
  durationMs: z.number(),
});
export type Observation = z.infer<typeof Observation>;

export const Status = z.enum(['PASS', 'FAIL', 'SKIP', 'ERROR']);
export type Status = z.infer<typeof Status>;

export const Scope = z.enum(['project', 'local', 'user']);
export type Scope = z.infer<typeof Scope>;

export const Kind = z.enum(['settings', 'deny', 'hooks', 'skills', 'memory', 'mcp']);
export type Kind = z.infer<typeof Kind>;

export const Source = z.object({
  scope: Scope, path: z.string(), pointer: z.string().optional(), line: z.number().int().positive().optional(),
});
export type Source = z.infer<typeof Source>;

export const Verdict = z.object({
  status: Status,
  reason: z.string(),
  summary: z.string(),
  next: z.string().optional(),
  evidence: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
});
export type Verdict = z.infer<typeof Verdict>;

export const Check = Verdict.extend({
  id: z.string(), kind: Kind, level: z.enum(['static', 'runtime']), title: z.string(),
  source: Source, expectation: z.string(), durationMs: z.number(),
});
export type Check = z.infer<typeof Check>;

export const Note = z.object({ path: z.string(), pointer: z.string().optional(), action: z.enum(['omitted', 'substituted', 'excluded', 'warning']), detail: z.string() });
export type Note = z.infer<typeof Note>;

export const Report = z.object({
  schemaVersion: z.literal(1),
  toolVersion: z.string(),
  runtime: z.object({
    claudeVersion: z.string(), observedVersion: z.string().nullable(), adapter: z.string(),
    image: z.string(), platform: z.string(),
  }),
  scopes: z.object({ selected: z.array(Scope), omitted: z.array(z.string()) }),
  fixtureFingerprint: z.string(),
  coverage: z.object({
    discovered: z.number(), applicable: z.number(), conclusive: z.number(),
    passed: z.number(), failed: z.number(), skipped: z.number(), errors: z.number(),
  }),
  complete: z.boolean(),
  exitCode: z.number(),
  checks: z.array(Check),
  notes: z.array(Note),
  startedAt: z.string(),
  durationMs: z.number(),
});
export type Report = z.infer<typeof Report>;
