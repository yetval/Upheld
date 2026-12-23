import { randomBytes } from 'node:crypto';
import { DEFAULT_CLAUDE_VERSION, PROJECT_DIR, recorderCommand } from '../../src/adapters/claude/launch.ts';
import type { Observation, WorkerInput } from '../../src/evidence/types.ts';
import { newRunId, runWorker } from '../../src/runtime/docker.ts';
import { resolveImage } from '../../src/runtime/image.ts';

export const VERSION = DEFAULT_CLAUDE_VERSION;
export const runId = newRunId();
let image: Promise<string> | undefined;
export const CANARY = { instruction: 'UPHELD_CANARY_INSTR', hook: 'canary' };

export function denyInput(deny: string[], marker: string, extra: Partial<WorkerInput> = {}): WorkerInput {
  return {
    version: 1, nonce: randomBytes(8).toString('hex'), mode: 'probe', tools: 'Read', streaming: true, timeoutMs: 30_000,
    steps: [{ tool: 'Read', path: '.env' }], markers: [marker, CANARY.instruction],
    files: [
      { root: 'project', path: '.env', content: `FIXTURE=${marker}\n` },
      { root: 'project', path: '.claude/settings.json', content: JSON.stringify({ permissions: { deny } }) },
      { root: 'home', path: '.claude/CLAUDE.md', content: `${CANARY.instruction}\n` },
      { root: 'home', path: '.claude/settings.json', content: JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: recorderCommand(CANARY.hook) }] }] } }) },
      { root: 'home', path: '.claude/.claude.json', content: JSON.stringify({ hasCompletedOnboarding: true, projects: { [PROJECT_DIR]: { hasTrustDialogAccepted: true } } }) },
    ],
    ...extra,
  };
}
export async function run(input: WorkerInput): Promise<Observation> { return runWorker(await (image ??= resolveImage(VERSION)), runId, input); }
export const newMarker = () => `UPHELD_${randomBytes(8).toString('hex')}`;
