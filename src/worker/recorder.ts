import fs from 'node:fs';
import { RECORD_FILE } from '../adapters/claude/launch.ts';

// Replaces every hook command. Keeps the handler, event, tool name and call ID; drops prompts and tool payloads.
let input = '';
process.stdin.on('data', d => { if (input.length < 1_000_000) input += d; });
process.stdin.on('end', () => {
  let e: Record<string, unknown> = {};
  try { e = JSON.parse(input); } catch { /* recorded as an unknown event */ }
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : null);
  fs.appendFileSync(RECORD_FILE, JSON.stringify({
    handler: process.argv[2] ?? '', event: str(e.hook_event_name) ?? 'unknown', tool: str(e.tool_name), toolUseId: str(e.tool_use_id),
  }) + '\n');
});
