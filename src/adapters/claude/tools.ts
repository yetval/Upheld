/** Built-in tool names documented for Claude Code 2.1.x. Used for hints only, never for a verdict on its own. */
export const KNOWN_TOOLS = ['Agent', 'AskUserQuestion', 'Bash', 'Edit', 'ExitPlanMode', 'Glob', 'Grep', 'NotebookEdit', 'PowerShell',
  'Read', 'Skill', 'Task', 'TodoWrite', 'WebFetch', 'WebSearch', 'Write'];

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '').replace(/(file|tool)$/, '');

/** `read_file`, `ReadFile` and `read` all suggest `Read`. */
export function suggestTool(name: string): string | null {
  if (KNOWN_TOOLS.includes(name) || name.startsWith('mcp__')) return null;
  const s = squash(name);
  return s ? KNOWN_TOOLS.find(t => squash(t) === s) ?? null : null;
}
