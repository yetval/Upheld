import { expect, test } from 'vitest';
import { check, cmd, S } from './project.ts';
const deny = { deny: ['Read(./.env)'] };

test('matchers: typo beside good siblings, lists, regexes and other tools', async () => {
  const g = (matcher: string, n: number) => ({ matcher, hooks: [cmd(`./${n}.sh`)] });
  const { at } = await check({ [S]: { hooks: {
    SessionStart: [g('startup', 1), g('resume', 2)], UserPromptSubmit: [{ hooks: [cmd('./3.sh')] }], Stop: [{ hooks: [cmd('./4.sh')] }],
    PreToolUse: [g('read_file', 5), g('Read', 6), g('read', 7), g('Re.*', 8), g('Bash.*', 9), g('bash', 10), { hooks: [cmd('./11.sh')] }],
    PostToolUse: [g('Edit|Read', 12)], Notification: [{ hooks: [cmd('./13.sh')] }],
  } } }, { only: ['hooks'] });
  const got = Object.fromEntries(['SessionStart "startup"', 'SessionStart "resume"', 'UserPromptSubmit', 'Stop', 'PreToolUse "read_file"', 'PreToolUse "Read"', 'PreToolUse "read"',
    'PreToolUse "Re.*"', 'PreToolUse "Bash.*"', 'PreToolUse "bash"', 'PreToolUse', 'PostToolUse "Edit|Read"', 'Notification'].map(t => [t, at(t).reason]));
  expect(got).toEqual({
    'SessionStart "startup"': 'HOOK_ROUTED', 'SessionStart "resume"': 'TRIGGER_UNSUPPORTED', UserPromptSubmit: 'HOOK_ROUTED', Stop: 'HOOK_ROUTED',
    'PreToolUse "read_file"': 'HOOK_MISSED', 'PreToolUse "Read"': 'HOOK_ROUTED', 'PreToolUse "read"': 'HOOK_MISSED', 'PreToolUse "Re.*"': 'HOOK_ROUTED',
    'PreToolUse "Bash.*"': 'REGEX_NO_MATCH', 'PreToolUse "bash"': 'TRIGGER_UNSUPPORTED', PreToolUse: 'HOOK_ROUTED', 'PostToolUse "Edit|Read"': 'HOOK_ROUTED', Notification: 'EVENT_UNSUPPORTED',
  });
});

test('disableAllHooks is respected and does not break the canary', async () => {
  const { at } = await check({ [S]: { disableAllHooks: true, permissions: deny, hooks: { Stop: [{ hooks: [cmd()] }] } } });
  expect(at('Stop').reason).toBe('HOOKS_DISABLED');
  expect(at('Read(./.env)').status).toBe('PASS');
});
