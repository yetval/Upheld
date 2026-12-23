import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Observation, type WorkerInput } from '../evidence/types.ts';
import { docker, LABEL } from './image.ts';

const MAX_OUTPUT = 8 * 1024 * 1024;
export const newRunId = () => randomBytes(6).toString('hex');

/** The isolation profile. No mounts, no ports, no network, no privileges. */
export function isolationArgs(runId: string, name: string): string[] {
  const tmpfs = (size: string) => `rw,nosuid,nodev,size=${size},uid=1000,gid=1000,mode=0700`;
  return ['run', '--rm', '-i', '--init', '--name', name, '--label', `${LABEL}.run=${runId}`, '--label', `${LABEL}.pid=${process.pid}`, '--pull', 'never',
    '--network', 'none', '--read-only', '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--memory', '1g', '--memory-swap', '1g', '--cpus', '2', '--pids-limit', '256',
    '--tmpfs', `/work:${tmpfs('128m')}`, '--tmpfs', `/tmp:${tmpfs('128m')}`];
}

export class WorkerError extends Error { constructor(readonly code: string, message: string) { super(message); } }

export async function runWorker(image: string, runId: string, input: WorkerInput): Promise<Observation> {
  const name = `upheld-${runId}-${randomBytes(4).toString('hex')}`;
  const child = spawn('docker', [...isolationArgs(runId, name), image], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '', killed: string | null = null;
  const kill = (why: string) => { killed ??= why; void docker(['rm', '-f', name]).catch(() => {}); };
  child.stdout.on('data', d => { if (out.length + d.length > MAX_OUTPUT) kill('OUTPUT_TOO_LARGE'); else out += d; });
  child.stderr.on('data', d => { if (err.length < 4000) err += d; });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(input));
  // The worker enforces the case deadline itself; this catches a worker that cannot.
  const timer = setTimeout(() => kill('WORKER_TIMEOUT'), input.timeoutMs + 10_000);
  const code = await new Promise<number | null>((ok, fail) => { child.on('error', fail); child.on('close', ok); }).finally(() => clearTimeout(timer));
  if (killed) throw new WorkerError(killed, 'the worker was stopped by the runner');
  if (code !== 0) throw new WorkerError('WORKER_EXIT', `the worker exited with ${code}: ${err.trim().slice(0, 300)}`);
  let parsed: unknown;
  try { parsed = JSON.parse(out); } catch { throw new WorkerError('WORKER_OUTPUT', 'the worker returned invalid output'); }
  const obs = Observation.safeParse(parsed);
  if (!obs.success) throw new WorkerError('WORKER_OUTPUT', 'the worker returned output that does not match the schema');
  return obs.data;
}

/** Removes only containers labelled with this run's own ID. */
export async function cleanup(runId: string): Promise<void> {
  const ids = await docker(['ps', '-aq', '--filter', `label=${LABEL}.run=${runId}`]).catch(() => '');
  if (ids) await docker(['rm', '-f', ...ids.split('\n')]).catch(() => {});
}
