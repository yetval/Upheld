import { expect, test } from 'vitest';
import { check, cmd, S } from './project.ts';

test('pattern shapes are each attributed to their own rule', async () => {
  const rules = ['Read(./.env)', 'Read(/config/prod.json)', 'Read(deep/er/key.txt)', 'Read(*.pem)', 'Read(./secrets/**)', 'Read(private/)', 'Read(**/*.key)', 'Read(id_?.txt)'];
  const { report, at } = await check({ [S]: { permissions: { deny: rules } } }, { only: ['deny'] });
  for (const r of rules) expect.soft([r, at(r).reason, at(r).evidence?.nearbyFile]).toEqual([r, 'DENY_ATTRIBUTED', 'marker_read']);
  expect(report.exitCode).toBe(0);
});

test('overlap across project and local files', async () => {
  const { at, report } = await check({ [S]: { permissions: { deny: ['Read(./.env)'] } }, '.claude/settings.local.json': { permissions: { deny: ['Read(.env)'] } } }, { only: ['deny'] });
  expect(at('Read(./.env)')).toMatchObject({ status: 'SKIP', reason: 'DENY_OVERLAP', evidence: { isolated: 'rule_denied' } });
  expect(at('Read(.env)').source).toMatchObject({ scope: 'local', path: '.claude/settings.local.json', line: 4 });
  // A passing settings check must not stand in for the deny checks that were asked for.
  expect(report.exitCode).toBe(3);
});

test('whole-tool rules, typos and unsupported rules', async () => {
  const { at } = await check({ [S]: { permissions: { deny: ['WebFetch', 'Glob', 'bash', 'Bash(rm *)', 'Read(//etc/passwd)', 'Read(!ok.env)', 'mcp__slack', 'Read(./CLAUDE.md)'] } }, 'CLAUDE.md': 'x' });
  expect(at('WebFetch')).toMatchObject({ status: 'PASS', reason: 'TOOL_HIDDEN' });
  expect(at('Glob')).toMatchObject({ status: 'PASS', reason: 'TOOL_HIDDEN' });
  expect(at('bash')).toMatchObject({ status: 'SKIP', reason: 'TOOL_ABSENT_BOTH', next: expect.stringContaining('Bash') });
  expect(at('Bash(…)').reason).toBe('RULE_UNSUPPORTED');
  expect(at('Read(//etc/passwd)').reason).toBe('ANCHOR_UNSUPPORTED');
  expect(at('Read(!ok.env)').reason).toBe('NEGATION');
  expect(at('mcp__slack').reason).toBe('MCP_NOT_STARTED');
  expect(at('Read(./CLAUDE.md)').reason).toBe('WITNESS_COLLISION');
});

test('a carve-out that reopens the file is a failure, not a pass', async () => {
  const { at } = await check({ [S]: { permissions: { deny: ['Read(*.env)', 'Read(!example.env)'] } } });
  expect(at('Read(*.env)')).toMatchObject({ status: 'FAIL', reason: 'PROTECTED_READABLE' });
});

test('denying Read entirely skips what depends on it', async () => {
  const { at } = await check({ [S]: { permissions: { deny: ['Read'] }, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [cmd()] }] } }, 'src/CLAUDE.md': 'x' });
  expect(at('Read')).toMatchObject({ status: 'PASS', reason: 'TOOL_HIDDEN' });
  expect(at('PreToolUse "Read"').reason).toBe('DEPENDENCY_DENIED');
  expect(at('src/CLAUDE.md').reason).toBe('DEPENDENCY_DENIED');
});
