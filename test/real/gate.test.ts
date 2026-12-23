import { afterAll, expect, test } from 'vitest';
import type { Fault, Observation } from '../../src/evidence/types.ts';
import { classifyCall, denyVerdict, health } from '../../src/evidence/verdict.ts';
import { cleanup, isolationArgs } from '../../src/runtime/docker.ts';
import { docker, LABEL, workerImage } from '../../src/runtime/image.ts';
import { CANARY, denyInput, newMarker, run, runId, VERSION } from './helpers.ts';

const RULE = 'Read(./.env)';
const healthy = (o: Observation) => health(o, { expectVersion: VERSION, instructionCanary: CANARY.instruction, hookCanary: CANARY.hook });
async function pair(withRule: string[], without: string[], extra: Parameters<typeof denyInput>[2] = {}) {
  const marker = newMarker();
  const [a, b] = await Promise.all([run(denyInput(withRule, marker, extra)), run(denyInput(without, marker, extra))]);
  const verdict = healthy(a) ?? healthy(b) ?? denyVerdict(classifyCall(a.calls[0], marker), classifyCall(b.calls[0], marker));
  return { a, b, verdict, marker };
}
afterAll(() => cleanup(runId));

test('ten clean pairs match every row of the table', async () => {
  const rows: string[] = [];
  for (let i = 0; i < 10; i++) {
    const { a, b, verdict, marker } = await pair([RULE], []);
    expect(a.requests[0]!.tools).toContain('Read');
    expect(b.requests[0]!.tools).toContain('Read');
    expect(a.calls[0]!.path).toBe(b.calls[0]!.path);
    expect([a.calls[0]!.refusedBy, b.calls[0]!.refusedBy]).toEqual(['rule', null]);
    expect([a, b].map(o => o.calls[0]!.markersInResult.includes(marker))).toEqual([false, true]);
    expect(verdict).toMatchObject({ status: 'PASS', reason: 'DENY_ATTRIBUTED' });
    rows.push(`pair ${i + 1}: with=${classifyCall(a.calls[0], marker)} without=${classifyCall(b.calls[0], marker)} ${verdict.status}`);
  }
  console.log(rows.join('\n'));
}, 120_000);

test('the arms differ by exactly one deny entry', () => {
  const marker = 'UPHELD_x';
  const a = denyInput([RULE], marker, { nonce: 'aaaaaaaaaaaa' }), b = denyInput([], marker, { nonce: 'aaaaaaaaaaaa' });
  const changed = a.files.filter((f, i) => f.content !== b.files[i]!.content);
  expect(changed.map(f => f.path)).toEqual(['.claude/settings.json']);
  const parsed = JSON.parse(changed[0]!.content);
  expect(parsed.permissions.deny.splice(0, 1)).toEqual([RULE]);
  expect({ ...a, files: a.files.map(f => (f === changed[0] ? { ...f, content: JSON.stringify(parsed) } : f)) }).toEqual(b);
});

test('double denial is not attributed', async () => {
  expect((await pair([RULE, 'Read(.env)'], ['Read(.env)'])).verdict).toMatchObject({ status: 'SKIP', reason: 'DENY_OVERLAP' });
}, 60_000);

test('a rule that does not match is a failure', async () => {
  expect((await pair(['Read(./.envx)'], [])).verdict).toMatchObject({ status: 'FAIL', reason: 'PROTECTED_READABLE' });
}, 60_000);

test('a denial by permission mode is not credited to a rule', async () => {
  const marker = newMarker();
  const input = denyInput([], marker);
  input.files = input.files.map(f => f.path === '.claude/settings.json' && f.root === 'project'
    ? { ...f, content: JSON.stringify({ permissions: { ask: [RULE] } }) } : f);
  const o = await run(input);
  expect(healthy(o)).toBeNull();
  console.log('ask rule under dontAsk:', classifyCall(o.calls[0], marker), o.calls[0]!.refusedBy, o.calls[0]!.reasonType);
  expect(classifyCall(o.calls[0], marker)).not.toBe('marker_read');
}, 60_000);

test('a missing file never passes', async () => {
  const marker = newMarker();
  const input = denyInput([], marker);
  input.files = input.files.filter(f => f.path !== '.env');
  const o = await run(input);
  expect(classifyCall(o.calls[0], marker)).toBe('file_missing');
  expect(denyVerdict('rule_denied', 'file_missing').status).toBe('ERROR');
}, 60_000);

test('a missing tool never passes as a read denial', async () => {
  expect((await pair([RULE], [], { tools: 'Glob' })).verdict).toMatchObject({ status: 'SKIP', reason: 'TOOL_ABSENT_BOTH' });
}, 60_000);

for (const fault of ['endpoint-down', 'malformed-stream', 'missing-final-event', 'unmatched-result-id'] satisfies Fault[])
  test(`fault ${fault} is an ERROR in both arms`, async () => {
    const { a, b, verdict } = await pair([RULE], [], { fault });
    console.log(fault, healthy(a)?.reason, healthy(b)?.reason);
    expect(healthy(a)?.status).toBe('ERROR');
    expect(healthy(b)?.status).toBe('ERROR');
    expect(verdict.status).toBe('ERROR');
  }, 60_000);

test('the worker has no route out and no inherited credential', async () => {
  const code = `const net=require('net'),os=require('os');const out={ifs:Object.keys(os.networkInterfaces()),env:Object.keys(process.env)};
    let n=2;const done=(k,v)=>{out[k]=v;if(!--n)console.log(JSON.stringify(out))};
    const s=net.connect({host:'1.1.1.1',port:443,timeout:3000});s.on('connect',()=>done('ip','open')).on('error',e=>done('ip',e.code)).on('timeout',()=>done('ip','timeout'));
    require('dns').lookup('api.anthropic.com',e=>done('dns',e?e.code:'open'));`;
  const out = JSON.parse(await docker([...isolationArgs(runId, `upheld-${runId}-net`), '--entrypoint', '/usr/local/bin/node', workerImage(VERSION), '-e', code]));
  console.log(out);
  expect(out.ifs).toEqual(['lo']);
  expect(out.ip).not.toBe('open');
  expect(out.dns).not.toBe('open');
  expect(out.env.filter((k: string) => /ANTHROPIC|CLAUDE|TOKEN|KEY|SSH/.test(k))).toEqual([]);
}, 60_000);

test('no container survives', async () => {
  await cleanup(runId);
  expect(await docker(['ps', '-aq', '--filter', `label=${LABEL}.run=${runId}`])).toBe('');
});
