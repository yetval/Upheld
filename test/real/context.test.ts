import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { check, project, S } from './project.ts';
const skill = (front: string, body = 'body') => `---\n${front}\n---\n${body}\n`;

test('skills: visible, hidden, loose YAML, no description, conflicts of support', async () => {
  const { at } = await check({
    '.claude/skills/vis/SKILL.md': skill('name: vis\ndescription: Does a thing.'),
    '.claude/skills/hid/SKILL.md': skill('name: hid\ndescription: Hidden.\ndisable-model-invocation: true'),
    '.claude/skills/model-only/SKILL.md': skill('name: model-only\ndescription: M.\nuser-invocable: false'),
    '.claude/skills/loose/SKILL.md': skill('name: loose\ndescription: Use when: the user asks'),
    '.claude/skills/bare/SKILL.md': 'Just a body line.\n',
    '.claude/skills/pathy/SKILL.md': skill('name: pathy\ndescription: P.\npaths: src/**'),
  });
  expect(Object.fromEntries(['vis', 'hid', 'model-only', 'loose', 'bare', 'pathy'].map(n => [n, at(n).reason]))).toEqual(
    { vis: 'SKILL_LISTED', hid: 'SKILL_HIDDEN', 'model-only': 'SKILL_LISTED', loose: 'SKILL_LISTED', bare: 'SKILL_LISTED', pathy: 'CONDITION_UNSUPPORTED' });
});

test('denying the Skill tool is a dependency, not a skill failure', async () => {
  const { at } = await check({ [S]: { permissions: { deny: ['Skill'] } }, '.claude/skills/vis/SKILL.md': skill('name: vis\ndescription: D.') });
  expect(at('vis').reason).toBe('DEPENDENCY_DENIED');
  expect(at('Skill', 'deny').reason).toBe('TOOL_HIDDEN');
});

test('instructions: startup, nested, path rules, imports and cycles', async () => {
  const { at } = await check({
    '.git/HEAD': 'ref: refs/heads/main\n',
    'CLAUDE.md': 'Root. See @docs/a.md and @docs/gone.md and @~/x.md\n```\n@docs/in-code.md\n```\n' + 'Long text. '.repeat(3000),
    'CLAUDE.local.md': 'Local.', '.claude/CLAUDE.md': 'Second.', 'docs/a.md': 'See @b.md', 'docs/b.md': 'Back to @a.md', 'docs/in-code.md': 'no',
    'src/CLAUDE.md': 'Nested.', 'src/deep/CLAUDE.md': 'Deeper.',
    '.claude/rules/always.md': 'Always.', '.claude/rules/ts.md': skill('paths:\n  - "src/**/*.{ts,tsx}"'),
    '.claude/rules/loose.md': '---\npaths: **/*.py\n---\nPy.\n', '.claude/rules/broken.md': '---\npaths: ["lib/**"\n---\nBroken.\n',
  });
  const got = (t: string) => at(t, 'memory').reason;
  expect.soft(['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '.claude/rules/always.md'].map(got)).toEqual(Array(4).fill('MEMORY_LOADED'));
  expect.soft(['src/CLAUDE.md', 'src/deep/CLAUDE.md'].map(got)).toEqual(Array(2).fill('MEMORY_ON_DEMAND'));
  expect.soft(['.claude/rules/ts.md', '.claude/rules/loose.md'].map(got)).toEqual(Array(2).fill('RULE_APPLIED'));
  expect.soft(got('.claude/rules/broken.md')).toBe('RULE_NOT_APPLIED');
  expect.soft(['CLAUDE.md → @docs/a.md', 'docs/a.md → @docs/b.md'].map(got)).toEqual(Array(2).fill('IMPORT_LOADED'));
  expect.soft(got('docs/b.md → @docs/a.md')).toBe('IMPORT_CYCLE');
  expect.soft(got('CLAUDE.md → @docs/gone.md')).toBe('IMPORT_NOT_FOUND');
  expect.soft(got('CLAUDE.md → @~/x.md')).toBe('IMPORT_EXTERNAL');
});

test('a nested file pulled in at startup is reported as early', async () => {
  const { at } = await check({ 'CLAUDE.md': '@src/CLAUDE.md', 'src/CLAUDE.md': 'Nested.' });
  expect(at('src/CLAUDE.md').reason).toBe('MEMORY_EARLY');
});

test('user scope is read only on request', async () => {
  const home = project({ 'settings.json': { permissions: { deny: ['Read(.env)', 'Read(/x)'] } }, 'CLAUDE.md': 'User.', 'skills/u/SKILL.md': skill('name: u\ndescription: U.') });
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  try {
    const off = await check({ 'CLAUDE.md': 'x' });
    expect(off.report.checks.every(c => c.source.scope !== 'user')).toBe(true);
    expect(off.report.scopes.omitted).toContain('user');
    const on = await check({ 'CLAUDE.md': 'x' }, { scopes: ['project', 'local', 'user'] });
    expect(on.at('Read(.env)').reason).toBe('DENY_ATTRIBUTED');
    expect(on.at('Read(/x)').reason).toBe('ANCHOR_UNSUPPORTED');
    expect(on.at('~/.claude/CLAUDE.md').reason).toBe('MEMORY_LOADED');
    expect(on.at('u').reason).toBe('SKILL_LISTED');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
    fs.rmSync(path.resolve(home), { recursive: true, force: true });
  }
});
