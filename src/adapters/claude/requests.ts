/** Decoding of what Claude Code 2.1.x puts in a Messages request. Version-specific knowledge lives here. */
export interface ApiBlock { type: string; text?: string; content?: unknown; tool_use_id?: string; is_error?: boolean }
export interface ApiRequest {
  model: string;
  stream?: boolean;
  system?: string | ApiBlock[];
  messages: { role: string; content: string | ApiBlock[] }[];
  tools?: { name: string; input_schema?: { properties?: Record<string, unknown>; required?: string[] } }[];
}

/** Model-visible text, excluding the probe prompt, tool schemas, assistant turns and tool results. */
export function contextTexts(req: ApiRequest, prompt: string): string[] {
  const out: string[] = [];
  const add = (content: string | ApiBlock[] | undefined) => {
    if (typeof content === 'string') out.push(content);
    else for (const b of content ?? []) if (b.type === 'text' && typeof b.text === 'string') out.push(b.text);
  };
  add(req.system);
  for (const m of req.messages) if (m.role !== 'assistant') add(m.content);
  return out.filter(t => t.trim() !== prompt);
}

export function resultText(block: ApiBlock): string {
  if (typeof block.content === 'string') return block.content;
  if (!Array.isArray(block.content)) return '';
  return (block.content as ApiBlock[]).map(b => (typeof b.text === 'string' ? b.text : '')).join('\n');
}

export function findMarkers(texts: string[], markers: string[]): string[] {
  return markers.filter(m => texts.some(t => t.includes(m)));
}

const SKILL_HEADER = 'skills are available for use with the Skill tool';

/** Reads only the model-visible listing. Returns null when the listing cannot be recognised. */
export function parseSkills(texts: string[], markers: string[]): { name: string; markers: string[] }[] | null {
  const text = texts.find(t => t.includes(SKILL_HEADER));
  if (!text) return null;
  const lines = text.slice(text.indexOf(SKILL_HEADER)).split('\n').slice(1);
  const skills: { name: string; markers: string[] }[] = [];
  for (const line of lines) {
    const m = /^- ([^\s:][^:\n]*(?::[^\s:][^:\n]*)?)(?:: (.*))?$/.exec(line);
    if (m) skills.push({ name: m[1]!, markers: findMarkers([m[2] ?? ''], markers) });
    else if (skills.length && line.startsWith('#')) break;
  }
  return skills.length ? skills : null;
}
