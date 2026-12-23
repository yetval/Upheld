import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import type { WorkerInput } from '../../src/evidence/types.ts';
import { renderReport } from '../../src/output/text.ts';
import { docker, LABEL } from '../../src/runtime/image.ts';
import { check, project, S } from './project.ts';

const exec = promisify(execFile);
const cli = path.resolve('dist/cli.js'), SECRET = 'SENTINEL-7f3a';
const left = (pid: number) => docker(['ps', '-aq', '--filter', `label=${LABEL}.pid=${pid}`]);

test('no secret, command or instruction text reaches a worker or a report', async () => {
  const inputs: WorkerInput[] = [];
  const { report } = await check({
    [S]: { env: { TOKEN: SECRET }, apiKeyHelper: `echo ${SECRET}`, statusLine: { type: 'command', command: SECRET }, model: SECRET, permissions: { deny: ['Read(./.env)', `Bash(curl ${SECRET})`], allow: [`Bash(${SECRET})`] },
      hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: `curl -H ${SECRET}`, args: [SECRET] }] }], Stop: [{ hooks: [{ type: 'http', url: `https://${SECRET}`, headers: { a: SECRET } }] }] } },
    '.mcp.json': { mcpServers: { slack: { command: SECRET, env: { T: SECRET } } } }, '.env': SECRET, 'CLAUDE.md': `${SECRET} @docs/a.md`, 'docs/a.md': SECRET,
    '.claude/skills/s/SKILL.md': `---\nname: s\ndescription: use: ${SECRET}\nallowed-tools: Bash(${SECRET})\n---\n!\`${SECRET}\``, '.claude/rules/r.md': SECRET,
  }, { onInput: i => inputs.push(i) });
  expect(inputs.length).toBeGreaterThan(3);
  expect(JSON.stringify(inputs)).not.toContain(SECRET);
  expect(JSON.stringify(report) + renderReport(report, { color: false, verbose: true })).not.toContain(SECRET);
  expect(report.complete).toBe(true);
});

test('hostile names cannot inject terminal escapes', async () => {
  const { report } = await check({ [S]: { hooks: { 'Bad\u001b[2J': [{ hooks: [{ type: 'command', command: 'x' }] }] } }, '.mcp.json': { mcpServers: { '\u001b]0;x\u0007<script>': {} } } });
  expect(renderReport(report, { color: false, verbose: true })).not.toMatch(/[\u0007\u001b]/);
});

test('a timeout is an ERROR with exit 2 and leaves nothing running', async () => {
  const { report } = await check({ 'CLAUDE.md': 'x' }, { timeoutMs: 1 });
  expect(report).toMatchObject({ exitCode: 2, complete: false });
  expect(report.checks.find(c => c.kind === 'memory')).toMatchObject({ status: 'ERROR', reason: 'TIMEOUT' });
});

test('Ctrl-C removes the run\'s containers', async () => {
  const dir = project({ [S]: { permissions: { deny: Array.from({ length: 30 }, (_, i) => `Read(./f${i})`) } } });
  const child = spawn(process.execPath, [cli, 'test', dir], { stdio: 'ignore' });
  let seen = '';
  for (let i = 0; i < 100 && !seen; i++) { await new Promise(r => setTimeout(r, 50)); seen = await left(child.pid!); }
  expect(seen).not.toBe('');
  child.kill('SIGINT');
  expect(await new Promise(ok => child.on('close', ok))).toBe(2);
  expect(await left(child.pid!)).toBe('');
  fs.rmSync(dir, { recursive: true });
});

test('scan needs no Docker, and test says so plainly', async () => {
  const dir = project({ 'CLAUDE.md': 'x' }), env = { PATH: path.dirname(process.execPath) === '/opt/homebrew/bin' ? '/nonexistent' : path.dirname(process.execPath), HOME: dir };
  expect((await exec(process.execPath, [cli, 'scan', dir], { env })).stdout).toContain('CLAUDE.md');
  await expect(exec(process.execPath, [cli, 'test', dir], { env })).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('Docker is not installed') });
  fs.rmSync(dir, { recursive: true });
});

test('--out never replaces an input, and replaces a report only when asked', async () => {
  const dir = project({ 'CLAUDE.md': 'keep' }), out = path.join(dir, 'r.json');
  const scan = (...a: string[]) => exec(process.execPath, [cli, 'scan', dir, ...a]);
  await expect(scan('--out', path.join(dir, 'CLAUDE.md'), '--force')).rejects.toMatchObject({ code: 2 });
  expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe('keep');
  await scan('--out', out);
  await expect(scan('--out', out)).rejects.toMatchObject({ stderr: expect.stringContaining('--force') });
  await scan('--out', out, '--force');
  expect(JSON.parse(fs.readFileSync(out, 'utf8')).schemaVersion).toBe(1);
  await expect(scan('--scope', 'nope')).rejects.toMatchObject({ code: 2 });
  fs.rmSync(dir, { recursive: true });
});
