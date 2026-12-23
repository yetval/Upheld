import { expect, test } from 'vitest';
import { check, cmd, S } from './project.ts';
const deny = { deny: ['Read(./.env)'] };

test('one hook without a command drops the whole file, deny rules included', async () => {
  const { at, report } = await check({ [S]: { permissions: deny, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [cmd()] }, { matcher: 'Edit', hooks: [{ type: 'command' }] }] } } });
  expect(at(S)).toMatchObject({ status: 'FAIL', reason: 'SETTINGS_NOT_LOADED' });
  expect(at(S).summary).toContain('hooks.PreToolUse.1.hooks.0');
  expect(at('Read(./.env)')).toMatchObject({ status: 'SKIP', reason: 'SOURCE_NOT_LOADED' });
  expect(report.exitCode).toBe(1);
});

test('a wrongly typed unrelated key drops the file; a valid one does not', async () => {
  const [bad, good] = await Promise.all([check({ [S]: { permissions: deny, cleanupPeriodDays: 'x' } }), check({ [S]: { permissions: deny, cleanupPeriodDays: 20, model: 'opus' } })]);
  expect(bad.at(S).reason).toBe('SETTINGS_NOT_LOADED');
  expect(good.at(S).reason).toBe('SETTINGS_LOADED');
  expect(good.at('Read(./.env)').status).toBe('PASS');
});

test('broken JSON in one file leaves the other in effect', async () => {
  const { at } = await check({ [S]: '{ "permissions": { "deny": ["Read(./a)"], } }', '.claude/settings.local.json': { permissions: deny } });
  expect(at(S)).toMatchObject({ status: 'FAIL', reason: 'SETTINGS_INVALID_JSON', level: 'static' });
  expect(at('Read(./.env)').reason).toBe('DENY_ATTRIBUTED');
});

test('skipped entries are named while the rest still works', async () => {
  const { at } = await check({ [S]: { permissions: { deny: ['Read(./x', 'Read(./.env)'] }, hooks: { NoSuchEvent: [{ hooks: [cmd()] }] } } });
  expect(at(S)).toMatchObject({ status: 'FAIL', reason: 'SETTINGS_ENTRY_SKIPPED' });
  expect(at('malformed rule').reason).toBe('ENTRY_REJECTED');
  expect(at('Read(./.env)').reason).toBe('DENY_ATTRIBUTED');
});
