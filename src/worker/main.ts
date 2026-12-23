import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME_DIR, launchArgs, launchEnv, PROJECT_DIR, promptFor, RECORD_FILE } from '../adapters/claude/launch.ts';
import { readSettingsIssues, readStream } from '../adapters/claude/output.ts';
import { WorkerInput, type Observation } from '../evidence/types.ts';
import { FakeApi } from '../fake-api/server.ts';
import { safeRelative } from '../fixtures/paths.ts';

const MAX_OUTPUT = 8 * 1024 * 1024;

async function main() {
  const started = Date.now();
  const input = WorkerInput.parse(JSON.parse(fs.readFileSync(0, 'utf8')));
  for (const d of [PROJECT_DIR, HOME_DIR, '/work/tmp', '/work/run']) fs.mkdirSync(d, { recursive: true });
  for (const f of input.files) {
    if (!safeRelative(f.path)) throw new Error('unsafe fixture path');
    const target = path.join(f.root === 'project' ? PROJECT_DIR : HOME_DIR, f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content, { flag: 'wx' });
  }

  const prompt = promptFor(input.nonce);
  const api = new FakeApi({
    nonce: input.nonce, prompt, markers: input.markers, fault: input.fault,
    steps: input.steps.map(s => {
      if (!safeRelative(s.path)) throw new Error('unsafe step path');
      return { tool: s.tool, path: s.path, input: { file_path: path.join(PROJECT_DIR, s.path) } };
    }),
  });
  const baseUrl = await api.start();

  const child = spawn('/usr/local/bin/claude', launchArgs({ prompt, mode: input.mode, tools: input.tools, maxTurns: input.steps.length + 2 }), {
    cwd: PROJECT_DIR, env: launchEnv(baseUrl), stdio: ['ignore', 'pipe', 'pipe'],
  });
  const buffers = { out: '', err: '' };
  let overflow = false;
  const collect = (key: 'out' | 'err') => (d: Buffer) => {
    if (buffers[key].length + d.length > MAX_OUTPUT) { overflow = true; child.kill('SIGKILL'); } else buffers[key] += d.toString('utf8');
  };
  child.stdout.on('data', collect('out'));
  child.stderr.on('data', collect('err'));
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, input.timeoutMs);
  const exitCode = await new Promise<number | null>((ok, fail) => { child.on('error', fail); child.on('close', ok); });
  clearTimeout(timer);
  api.finish();
  await api.stop();

  const { state } = api;
  const diagnostics = [...state.diagnostics];
  if (overflow) diagnostics.push({ code: 'OUTPUT_TOO_LARGE', detail: 'the CLI printed more than the limit' });
  let cliVersion: string | null = null;
  if (input.mode === 'probe') {
    const read = readStream(buffers.out, state.calls);
    cliVersion = read.cliVersion;
    diagnostics.push(...read.diagnostics);
  }
  let hooks: Observation['hooks'] = [];
  try { hooks = fs.readFileSync(RECORD_FILE, 'utf8').trim().split('\n').slice(0, 1000).map(l => JSON.parse(l)); } catch { /* no hook fired */ }

  const observation: Observation = {
    version: 1, cliVersion, exitCode, timedOut, requests: state.requests, calls: state.calls, hooks, skills: state.skills,
    settingsIssues: input.mode === 'load' ? readSettingsIssues(buffers.err) : [], diagnostics, durationMs: Date.now() - started,
  };
  fs.writeSync(1, JSON.stringify(observation));
}

main().then(() => process.exit(0), e => { fs.writeSync(2, `worker: ${e instanceof Error ? e.message.slice(0, 300) : 'failed'}`); process.exit(70); });
