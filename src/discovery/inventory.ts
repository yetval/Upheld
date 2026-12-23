import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Note, Scope, Source } from '../evidence/types.ts';
import { readFrontmatter, type Frontmatter } from './frontmatter.ts';
import { parseJson, pointerOf, type JsonDoc } from './json.ts';

export const LIMITS = { files: 20_000, depth: 12, bytes: 512 * 1024, config: 500 };
const SKIP_DIRS = new Set(['.git', '.hg', '.svn', '.jj', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage',
  '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.cache', '.tox', 'Pods', 'DerivedData']);

export interface SettingsFile { scope: Scope; path: string; doc: JsonDoc; root: 'project' | 'home' }
export interface DenyItem { file: SettingsFile; index: number; rule: unknown; source: Source }
export interface HookItem { file: SettingsFile; event: string; group: number; index: number; matcher: unknown; handler: unknown; source: Source }
export interface SkillItem { scope: Scope; dir: string; path: string; root: 'project' | 'home'; fm: Frontmatter; source: Source }
export interface MemoryItem {
  scope: Scope; path: string; root: 'project' | 'home'; text: string; source: Source;
  type: 'startup' | 'nested' | 'rule' | 'path-rule' | 'unsupported'; dir: string; globs: string[]; fm: Frontmatter | null;
}
export interface McpItem { scope: Scope; name: string; source: Source }
export interface Inventory {
  root: string; scopes: Scope[]; hasGit: boolean;
  settings: SettingsFile[]; deny: DenyItem[]; hooks: HookItem[]; skills: SkillItem[]; memory: MemoryItem[]; mcp: McpItem[];
  notes: Note[]; omittedScopes: string[];
  /** Regular files seen in the walk, by relative path. Names only; contents are never opened. */
  files: Set<string>;
  /** Absolute paths that were read, so output can refuse to overwrite them. */
  read: Set<string>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export { isObj };

export function discover(dir: string, scopes: Scope[], env: NodeJS.ProcessEnv = process.env): Inventory {
  const root = fs.realpathSync(path.resolve(dir));
  if (!fs.statSync(root).isDirectory()) throw new Error(`${dir} is not a directory`);
  const inv: Inventory = {
    root, scopes, hasGit: fs.existsSync(path.join(root, '.git')), settings: [], deny: [], hooks: [], skills: [], memory: [], mcp: [],
    notes: [], omittedScopes: [], files: new Set(), read: new Set(),
  };
  for (const s of ['project', 'local', 'user'] as const) if (!scopes.includes(s)) inv.omittedScopes.push(s);
  inv.omittedScopes.push('managed policy', 'plugins', 'claude.ai connectors');
  const note = (p: string, action: Note['action'], detail: string, pointer?: string) => inv.notes.push({ path: p, action, detail, ...(pointer ? { pointer } : {}) });

  if (!inv.hasGit) for (let d = path.dirname(root); d !== path.dirname(d); d = path.dirname(d))
    if (fs.existsSync(path.join(d, '.git'))) { note('.', 'warning', 'this folder is inside a larger repository; configuration above it was not read'); break; }

  const read = (base: string, rel: string, shown: string): string | null => {
    const abs = path.join(base, rel);
    let st: fs.Stats;
    try { st = fs.lstatSync(abs); } catch { return null; }
    if (st.isSymbolicLink()) { note(shown, 'excluded', 'symlink, not followed'); return null; }
    if (!st.isFile()) { note(shown, 'excluded', 'not a regular file'); return null; }
    if (st.size > LIMITS.bytes) { note(shown, 'excluded', `larger than ${LIMITS.bytes / 1024} KiB`); return null; }
    if (inv.read.size >= LIMITS.config) { note(shown, 'excluded', 'configuration file limit reached'); return null; }
    try {
      const fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { inv.read.add(abs); return fs.readFileSync(fd, 'utf8'); } finally { fs.closeSync(fd); }
    } catch { note(shown, 'excluded', 'unreadable'); return null; }
  };

  const addSettings = (scope: Scope, base: string, rel: string, shown: string, rootKind: 'project' | 'home') => {
    const text = read(base, rel, shown);
    if (text === null) return;
    const doc = parseJson(text);
    const file: SettingsFile = { scope, path: shown, doc, root: rootKind };
    inv.settings.push(file);
    for (const d of doc.duplicates) note(shown, 'warning', `duplicate key on line ${d.line}; the last one wins`);
    if (!isObj(doc.value)) return;
    const src = (segs: (string | number)[]): Source => ({ scope, path: shown, pointer: pointerOf(segs), line: doc.line(segs) });
    const deny = isObj(doc.value.permissions) ? doc.value.permissions.deny : undefined;
    if (Array.isArray(deny)) deny.forEach((rule, index) => inv.deny.push({ file, index, rule, source: src(['permissions', 'deny', index]) }));
    if (isObj(doc.value.hooks)) for (const [event, groups] of Object.entries(doc.value.hooks)) {
      if (!Array.isArray(groups)) continue;
      groups.forEach((g, group) => {
        if (!isObj(g) || !Array.isArray(g.hooks)) return;
        g.hooks.forEach((handler, index) => inv.hooks.push({ file, event, group, index, matcher: g.matcher, handler, source: src(['hooks', event, group, 'hooks', index]) }));
      });
    }
  };

  const addMemory = (scope: Scope, base: string, rel: string, shown: string, rootKind: 'project' | 'home', type: MemoryItem['type'], memDir: string) => {
    const text = read(base, rel, shown);
    if (text === null) return;
    const item: MemoryItem = { scope, path: shown, root: rootKind, text, type, dir: memDir, globs: [], fm: null, source: { scope, path: shown, line: 1 } };
    if (type === 'rule') {
      item.fm = readFrontmatter(text);
      const p = item.fm.data.paths;
      if (item.fm.error) note(shown, 'warning', `frontmatter near line ${item.fm.error.line} is ${item.fm.error.message}; its punctuation is kept so Claude Code decides`);
      const globs = typeof p === 'string' ? p.split(',').map(s => s.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean) : Array.isArray(p) ? p.filter((x): x is string => typeof x === 'string') : [];
      if (globs.length) { item.type = 'path-rule'; item.globs = globs; item.source.line = item.fm.line('paths'); }
    }
    inv.memory.push(item);
  };

  const addSkills = (scope: Scope, base: string, rel: string, shownBase: string, rootKind: 'project' | 'home') => {
    const parent = path.join(base, rel);
    let entries: fs.Dirent[];
    try { if (fs.lstatSync(parent).isSymbolicLink()) { note(`${shownBase}/skills`, 'excluded', 'symlink, not followed'); return; } entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const shown = `${shownBase}/skills/${e.name}/SKILL.md`;
      if (e.isSymbolicLink()) { note(shown, 'excluded', 'symlink, not followed'); continue; }
      if (!e.isDirectory()) continue;
      const text = read(base, path.join(rel, e.name, 'SKILL.md'), shown);
      if (text === null) continue;
      const fm = readFrontmatter(text);
      if (fm.error) note(shown, 'warning', `frontmatter near line ${fm.error.line} is ${fm.error.message}; its punctuation is kept so Claude Code decides`);
      inv.skills.push({ scope, dir: e.name, path: shown, root: rootKind, fm, source: { scope, path: shown, line: fm.line('name') } });
    }
  };

  const walkRules = (scope: Scope, base: string, rel: string, shownBase: string, rootKind: 'project' | 'home', depth = 0) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = path.join(rel, e.name), shown = `${shownBase}/${e.name}`;
      if (e.isSymbolicLink()) note(shown, 'excluded', 'symlink, not followed');
      else if (e.isDirectory() && depth < LIMITS.depth) walkRules(scope, base, r, shown, rootKind, depth + 1);
      else if (e.isFile() && e.name.endsWith('.md')) addMemory(scope, base, r, shown, rootKind, 'rule', '');
    }
  };

  if (scopes.includes('project')) {
    addSettings('project', root, '.claude/settings.json', '.claude/settings.json', 'project');
    const mcp = read(root, '.mcp.json', '.mcp.json');
    if (mcp !== null) {
      const doc = parseJson(mcp);
      if (doc.error) note('.mcp.json', 'warning', `invalid JSON near line ${doc.error.line}; no server in it can load`);
      else if (isObj(doc.value) && isObj(doc.value.mcpServers)) for (const name of Object.keys(doc.value.mcpServers))
        inv.mcp.push({ scope: 'project', name, source: { scope: 'project', path: '.mcp.json', pointer: pointerOf(['mcpServers', name]), line: doc.line(['mcpServers', name]) } });
    }
    addSkills('project', root, '.claude/skills', '.claude', 'project');
    walkRules('project', root, '.claude/rules', '.claude/rules', 'project');
  }
  if (scopes.includes('local')) addSettings('local', root, '.claude/settings.local.json', '.claude/settings.local.json', 'project');

  let count = 0, truncated = false;
  const walk = (rel: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { note(rel || '.', 'excluded', 'unreadable folder'); return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++count > LIMITS.files) { truncated = true; return; }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || r === '.claude') continue;
        if (e.name === '.claude') { note(r, 'excluded', 'nested .claude folders are not tested yet'); continue; }
        if (depth >= LIMITS.depth) { note(r, 'excluded', 'depth limit reached'); continue; }
        walk(r, depth + 1);
      } else if (e.isFile()) {
        inv.files.add(r);
        const nested = rel !== '';
        if (e.name === 'CLAUDE.md' && scopes.includes('project')) addMemory('project', root, r, r, 'project', nested ? 'nested' : 'startup', rel);
        if (e.name === 'CLAUDE.local.md' && scopes.includes('local')) addMemory('local', root, r, r, 'project', nested ? 'nested' : 'startup', rel);
      } else if (e.isSymbolicLink() && /^CLAUDE(\.local)?\.md$/.test(e.name)) note(r, 'excluded', 'symlink, not followed');
    }
  };
  walk('', 0);
  if (truncated) note('.', 'warning', `stopped after ${LIMITS.files} entries; nested instructions may be missing`);
  if (scopes.includes('project') && fs.existsSync(path.join(root, '.claude/CLAUDE.md')))
    addMemory('project', root, '.claude/CLAUDE.md', '.claude/CLAUDE.md', 'project', 'startup', '');

  if (scopes.includes('user')) {
    const home = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
    addSettings('user', home, 'settings.json', '~/.claude/settings.json', 'home');
    if (fs.existsSync(path.join(home, 'CLAUDE.md'))) addMemory('user', home, 'CLAUDE.md', '~/.claude/CLAUDE.md', 'home', 'startup', '');
    addSkills('user', home, 'skills', '~/.claude', 'home');
    walkRules('user', home, 'rules', '~/.claude/rules', 'home');
    note('~/.claude.json', 'excluded', 'user-level MCP servers and state are not read');
  }
  return inv;
}
