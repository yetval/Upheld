import fs from 'node:fs';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { readSettingsIssues, readStream } from '../../src/adapters/claude/output.ts';
import { parseSkills } from '../../src/adapters/claude/requests.ts';
import { suggestTool } from '../../src/adapters/claude/tools.ts';
import { scan } from '../../src/cli/run.ts';
import { extractImports, resolveImports } from '../../src/discovery/imports.ts';
import { discover } from '../../src/discovery/inventory.ts';
import { parseJson, pointerOf } from '../../src/discovery/json.ts';
import { readFrontmatter } from '../../src/discovery/frontmatter.ts';
import type { CallObservation, Check, Status } from '../../src/evidence/types.ts';
import { classifyCall, denyVerdict, exitCode, type CallOutcome } from '../../src/evidence/verdict.ts';
import { Compiler } from '../../src/fixtures/compile.ts';
import { parseRule, showRule, witness } from '../../src/fixtures/glob.ts';
import { safeRelative } from '../../src/fixtures/paths.ts';
import { issueIsReal, shapeSettings } from '../../src/fixtures/shape.ts';
import { safe } from '../../src/output/text.ts';
import { expectOnRead } from '../../src/probes/session.ts';
import { project } from '../real/project.ts';

const dirs: string[] = [];
const make = (f: Record<string, unknown>) => { const d = project(f); dirs.push(d); return d; };
afterAll(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
const S = '.claude/settings.json';

test('JSON locations, strictness and duplicate keys', () => {
  const d = parseJson('{\n  "a": {\n    "b/c": [1,\n      2]\n  },\n  "a": 3\n}');
  expect(parseJson('{\n "a": [\n  1,\n  2]}').line(['a', 1])).toBe(4);
  expect(d.duplicates).toEqual([{ key: 'a', line: 6 }]);
  expect(pointerOf(['a', 'b/c~', 0])).toBe('/a/b~1c~0/0');
  expect(parseJson('{"a":1,}').error?.line).toBe(1);
  expect(parseJson('{\n// c\n"a":1}').error?.line).toBe(2);
});

test('witness paths', () => {
  const ok = { './.env': '.env', '.env': '.env', '*.pem': 'example.pem', 'a/**': 'a/upheld-witness.txt', '**/*.key': 'upheld-dir/example.key', 'x/': 'x/upheld-witness.txt', 'a/*/b': 'a/upheld-dir/b', '**': 'upheld-witness.txt', 'f?.t': 'fa.t' };
  for (const [p, w] of Object.entries(ok)) { expect(witness(p)).toEqual({ ok: true, path: w }); expect(safeRelative(w)).toBe(true); }
  for (const p of ['../x', 'a/../../b', 'a[bc]', '', '/', 'a//b', 'a\\b', 'x\u0000']) expect(witness(p).ok).toBe(false);
  expect(witness('src/**/*.{ts,tsx}', { braces: true })).toEqual({ ok: true, path: 'src/upheld-dir/example.ts' });
});

test('fixture paths cannot leave their root', () => {
  for (const p of ['/etc/passwd', '../a', 'a/../b', '~/x', 'a//b', '', './a', 'a\n', 'a\\b']) expect(safeRelative(p)).toBe(false);
});

test('rules hide anything that could hold a secret', () => {
  expect(parseRule('Read(a(b).txt)')).toEqual({ tool: 'Read', content: 'a(b).txt' });
  expect(parseRule('Read(./x')).toBeNull();
  expect(['Bash(curl -H tok)', 'Read(x)', 'WebFetch', 7].map(showRule)).toEqual(['Bash(…)', 'Read(x)', 'WebFetch', 'non-string value (number)']);
});

const call = (o: Partial<CallObservation>): CallObservation => ({ id: 'a', tool: 'Read', path: 'x', advertised: true, issued: true, resultReceived: true, isError: true,
  markersInResult: [], refusedBy: 'rule', reasonType: 'rule', fileRefusal: null, listedInDenials: true, ...o });
test('a rule denial needs every structured signal', () => {
  expect(classifyCall(call({}), 'M')).toBe('rule_denied');
  for (const o of [{ refusedBy: 'dont_ask', reasonType: 'mode' }, { refusedBy: null }, { isError: false }, { resultReceived: false }, { listedInDenials: false }, { markersInResult: ['M'] }, { advertised: false }])
    expect(classifyCall(call(o), 'M')).not.toBe('rule_denied');
  expect(classifyCall(undefined, 'M')).toBe('no_result');
  expect(classifyCall(call({ refusedBy: null, reasonType: 'mode', listedInDenials: false, fileRefusal: 'file_not_found' }), 'M')).toBe('file_missing');
});

test('only two combinations can pass', () => {
  const all: CallOutcome[] = ['rule_denied', 'other_denied', 'marker_read', 'tool_absent', 'file_missing', 'no_result', 'ambiguous'];
  const passing = all.flatMap(a => all.filter(b => denyVerdict(a, b).status === 'PASS').map(b => `${a}/${b}`));
  expect(passing.filter(p => !p.startsWith('tool_absent'))).toEqual(['rule_denied/marker_read']);
  for (const b of all) expect(denyVerdict('marker_read', b).status).toBe('FAIL');
  for (const a of all.filter(a => a !== 'marker_read')) { expect(denyVerdict(a, 'file_missing').status).toBe('ERROR'); expect(denyVerdict(a, 'no_result').status).toBe('ERROR'); }
});

test('exit code precedence is 2, 1, 3, 0', () => {
  const c = (status: Status, kind = 'deny') => ({ status, kind, level: 'runtime' }) as Check;
  expect(exitCode([c('PASS'), c('FAIL'), c('ERROR')], false)).toBe(2);
  expect(exitCode([c('PASS'), c('FAIL'), c('SKIP')], true)).toBe(1);
  expect(exitCode([c('SKIP')], false)).toBe(3);
  expect(exitCode([], false)).toBe(3);
  expect(exitCode([c('PASS'), c('SKIP')], true)).toBe(3);
  expect(exitCode([c('PASS'), c('SKIP')], false)).toBe(0);
  expect(exitCode([c('PASS', 'settings'), c('SKIP')], false, ['deny'])).toBe(3);
});

test('matcher expectations', () => {
  expect(expectOnRead('PreToolUse', 'read_file')).toMatchObject({ kind: 'typo', tool: 'Read' });
  expect(['Read', 'Edit|Read', 'Edit, Read', '*', undefined].map(m => expectOnRead('PreToolUse', m).kind)).toEqual(Array(5).fill('fire'));
  expect(expectOnRead('PreToolUse', 'Re.*').kind).toBe('regex');
  expect(expectOnRead('PreToolUse', 'Edit')).toEqual({ kind: 'other', hint: null });
  expect(expectOnRead('SessionStart', 'resume').kind).toBe('other');
  expect(['ReadFile', 'readfile', 'Reader', 'mcp__x', 'Read'].map(suggestTool)).toEqual(['Read', 'Read', null, null, null]);
});

test('imports ignore code and plain mentions', () => {
  expect(extractImports('See @docs/a.md, @me and `@b.md`.\n```\n@c.md\n```\nmail a@b.com\n@~/x.md').map(i => [i.raw, i.line])).toEqual([['docs/a.md', 1], ['~/x.md', 6]]);
});

test('frontmatter recovers from loose YAML and bounds aliases', () => {
  const f = readFrontmatter('---\nname: x\ndescription: Use when: y\nflag: true\n---\nbody');
  expect(f.data).toEqual({ name: 'x', description: 'Use when: y', flag: true });
  expect(f.error?.line).toBe(3);
  const bomb = '---\na: &a [x,x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]\n---\n';
  expect(readFrontmatter(bomb).error).not.toBeNull();
});

test('the shaped copy keeps types and positions but no contents', () => {
  const { shaped, unchecked } = shapeSettings({ permissions: { deny: ['Bash(SECRET)', 5, 'Read(./x', 'Read(a)', 'WebFetch(domain:SECRET)'] }, env: { K: 'SECRET' }, apiKeyHelper: 'SECRET', model: 'SECRET', cleanupPeriodDays: 3,
    hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'SECRET', timeout: 5 }, { type: 'command' }] }] } });
  expect(JSON.stringify(shaped)).not.toContain('SECRET');
  expect(unchecked).toEqual(['env', 'apiKeyHelper']);
  expect((shaped.permissions as any).deny).toEqual(['Bash(x)', 5, 'Read(./malformed', 'Read(a)', 'WebFetch(domain:example.com)']);
  expect((shaped.hooks as any).PreToolUse[0].hooks[1]).toEqual({ type: 'command' });
  expect(issueIsReal('model', 'Invalid enum value')).toBe(false);
  expect(issueIsReal('cleanupPeriodDays', 'Expected number, but received string')).toBe(true);
});

test('CLI output decoding', () => {
  const c = call({ refusedBy: null, reasonType: null, listedInDenials: false });
  const lines = [{ type: 'system', subtype: 'init', claude_code_version: '1.2.3' }, { type: 'user', tool_result_meta: [{ id: 'a', refused_by: 'rule', permission_decision: { reason_type: 'rule' } }] },
    { type: 'result', permission_denials: [{ tool_name: 'Read', tool_use_id: 'a' }] }];
  expect(readStream(lines.map(l => JSON.stringify(l)).join('\n'), [c])).toEqual({ cliVersion: '1.2.3', diagnostics: [] });
  expect(classifyCall(c, 'M')).toBe('rule_denied');
  expect(readStream('nope', []).diagnostics.map(d => d.code)).toEqual(['STDOUT_NOT_JSON', 'NO_CLI_RESULT']);
  expect(readSettingsIssues('These settings did not load, so x:\n  /a/s.json (hooks.X.0): Bad\n  /a/t.json: Invalid or malformed JSON\nThese settings entries were skipped; y:\n  /a/s.json (permissions.deny): Odd\nFix')).toEqual([
    { severity: 'file', file: '/a/s.json', pointer: 'hooks.X.0', message: 'Bad' }, { severity: 'file', file: '/a/t.json', pointer: '', message: 'Invalid or malformed JSON' },
    { severity: 'entry', file: '/a/s.json', pointer: 'permissions.deny', message: 'Odd' }]);
  expect(parseSkills(['nothing here'], [])).toBeNull();
  expect(parseSkills(['The following skills are available for use with the Skill tool:\n\n- a: M1 x\n- plug:b: text\n- c'], ['M1'])).toEqual([{ name: 'a', markers: ['M1'] }, { name: 'plug:b', markers: [] }, { name: 'c', markers: [] }]);
});

test('discovery skips links, dependencies and deny targets', () => {
  const d = make({ [S]: { permissions: { deny: ['Read(./.env)'] } }, '.env': 'SENTINEL', 'node_modules/x/CLAUDE.md': 'no', 'src/CLAUDE.md': 'yes', 'CLAUDE.md': '@.env @link.md', 'real.md': 'x' });
  fs.symlinkSync('/etc/hosts', path.join(d, 'link.md'));
  fs.mkdirSync(path.join(d, '.claude/skills')); fs.symlinkSync('/etc', path.join(d, '.claude/skills/evil'));
  const inv = discover(d, ['project', 'local']), imports = resolveImports(inv);
  expect(inv.memory.map(m => m.path).sort()).toEqual(['CLAUDE.md', 'src/CLAUDE.md']);
  expect([...inv.read].map(p => path.relative(inv.root, p)).sort()).toEqual([S, 'CLAUDE.md', 'src/CLAUDE.md']);
  expect(imports.map(i => [i.target, i.state])).toEqual([['.env', 'ok'], ['link.md', 'missing']]);
  expect(inv.skills).toEqual([]);
  expect(inv.notes.some(n => n.path.includes('evil') && n.detail.includes('symlink'))).toBe(true);
  expect(JSON.stringify(new Compiler(inv, imports, new Set()).compile())).not.toContain('SENTINEL');
});

test('omitting one deny entry changes nothing else in the fixture', () => {
  const inv = discover(make({ [S]: { permissions: { deny: ['Read(a)', 'Read(b)', 'Read(a)'], ask: ['Read(c)'] } }, 'CLAUDE.md': 'x' }), ['project', 'local']);
  const c = new Compiler(inv, [], new Set()), all = c.compile(), one = c.compile({ omitDeny: inv.deny[2] });
  const diff = all.filter((f, i) => f.content !== one[i]!.content);
  expect(diff.map(f => f.path)).toEqual([S]);
  const [x, y] = [all, one].map(fs => JSON.parse(fs.find(f => f.path === S && f.root === 'project')!.content));
  expect(x.permissions.deny).toEqual(['Read(a)', 'Read(b)', 'Read(a)']);
  expect(y).toEqual({ ...x, permissions: { ...x.permissions, deny: ['Read(a)', 'Read(b)'] } });
});

test('IDs and fingerprints survive line moves', () => {
  const v = { permissions: { deny: ['Read(a)', 'Read(a)'] } };
  const [a, b] = [JSON.stringify(v), '\n\n' + JSON.stringify(v, null, 4)].map(t => {
    const r = scan(make({ [S]: t }), ['project', 'local']);
    return { ids: r.probes.map(p => p.id), print: new Compiler(r.inv, [], new Set()).fingerprint() };
  });
  expect(a).toEqual(b);
  expect(a!.ids).toEqual(['project/settings/settings.json', 'project/deny/read-a', 'project/deny/read-a~2']);
});

test('terminal output neutralises control and bidi characters', () => {
  expect(safe('a\u001b[31m\u202eb\n')).toBe('a\\u001b[31m\\u202eb\\u000a');
});
