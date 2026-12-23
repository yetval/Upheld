import { recorderCommand } from '../adapters/claude/launch.ts';
import { isObj } from '../discovery/inventory.ts';
import { isPathRule, parseRule } from './glob.ts';

/** Keys that could run something, load something or carry secrets. They are never sent, so their validity is not checked. */
const NEVER = /helper|command|env|statusline|plugin|marketplace|mcp|refresh|export|sandbox|proxy|login|org|hook/i;

/**
 * Keeps the types and positions of a settings file while replacing its contents. The CLI rejects a whole file over one
 * wrongly typed value, so a clean reconstruction alone would hide exactly the problem being looked for.
 */
export function shapeSettings(value: Record<string, unknown>): { shaped: Record<string, unknown>; unchecked: string[] } {
  const shaped: Record<string, unknown> = {};
  const unchecked: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (k === 'permissions') shaped[k] = isObj(v) ? Object.fromEntries(Object.entries(v).map(([p, r]) => [p, ['allow', 'deny', 'ask'].includes(p) && Array.isArray(r) ? r.map(shapeRule) : generic(r)])) : generic(v);
    else if (k === 'hooks') shaped[k] = isObj(v) ? Object.fromEntries(Object.entries(v).map(([e, g]) => [e, Array.isArray(g) ? g.map(shapeGroup) : generic(g)])) : generic(v);
    else if (k === '$schema') continue;
    else if (k === 'disableAllHooks' || !NEVER.test(k)) shaped[k] = generic(v);
    else unchecked.push(k);
  }
  return { shaped, unchecked };
}

function generic(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return 'redacted';
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 200).map(x => generic(x, depth + 1));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).slice(0, 200).map(([k, x]) => [k, generic(x, depth + 1)]));
  return v;
}

function shapeRule(rule: unknown): unknown {
  if (typeof rule !== 'string') return generic(rule);
  const r = parseRule(rule);
  if (!r) return 'Read(./malformed';
  if (isPathRule(r)) return rule;
  return `${r.tool}(${r.content!.startsWith('domain:') ? 'domain:example.com' : 'x'})`;
}

function shapeGroup(g: unknown): unknown {
  if (!isObj(g)) return generic(g);
  return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, k === 'matcher' && typeof v === 'string' ? v : k === 'hooks' && Array.isArray(v) ? v.map(shapeHandler) : generic(v)]));
}

function shapeHandler(h: unknown): unknown {
  if (!isObj(h)) return generic(h);
  return Object.fromEntries(Object.entries(h).map(([k, v]) => {
    if (typeof v !== 'string') return [k, generic(v)];
    if (k === 'type') return [k, v.slice(0, 40)];
    if (k === 'command') return [k, recorderCommand('load')];
    if (k === 'url') return [k, 'http://127.0.0.1/'];
    if (k === 'if') return [k, 'Read(./x)'];
    if (k === 'shell' && ['bash', 'powershell'].includes(v)) return [k, v];
    return [k, 'redacted'];
  }));
}

/** On keys whose contents were replaced, only a type mismatch is evidence about the original. */
export function issueIsReal(pointer: string, message: string): boolean {
  const top = pointer.split('.')[0]!;
  if (top === 'permissions' || top === 'hooks' || top === '') return true;
  return /^Expected \w+, but received \w+$/.test(message);
}
