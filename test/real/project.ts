import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as runTest, type TestOptions } from '../../src/cli/run.ts';
import type { Check, Report } from '../../src/evidence/types.ts';
import { DEFAULT_CLAUDE_VERSION } from '../../src/adapters/claude/launch.ts';

export function project(files: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upheld-test-'));
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), typeof c === 'string' ? c : JSON.stringify(c, null, 2));
  }
  return dir;
}
export async function check(files: Record<string, unknown>, opts: Partial<TestOptions> = {}): Promise<{ report: Report; at(title: string, kind?: string): Check }> {
  const dir = project(files);
  try {
    const { report } = await runTest({ dir, scopes: ['project', 'local'], only: null, version: DEFAULT_CLAUDE_VERSION, timeoutMs: 30_000, strict: false, concurrency: 2, ...opts });
    return { report, at: (title, kind) => {
      const c = report.checks.find(c => c.title === title && (!kind || c.kind === kind));
      if (!c) throw new Error(`no check "${title}" in ${report.checks.map(c => c.title).join(', ')}`);
      return c;
    } };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export const cmd = (command = './x.sh') => ({ type: 'command', command });
export const S = '.claude/settings.json';
