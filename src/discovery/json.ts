import { parseTree, type Node, type ParseError } from 'jsonc-parser';

export interface JsonDoc { value: unknown; error: { line: number } | null; line(pointer: (string | number)[]): number | undefined; duplicates: { key: string; line: number }[] }

const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

/** Strict JSON with source locations. Comments and trailing commas are errors, as they are for Claude Code. */
export function parseJson(text: string): JsonDoc {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false, allowEmptyContent: false });
  let value: unknown, error: JsonDoc['error'] = null;
  try { value = JSON.parse(text); } catch { error = { line: lineAt(text, errors[0]?.offset ?? 0) }; }
  const duplicates: JsonDoc['duplicates'] = [];
  const visit = (n: Node | undefined) => {
    if (n?.type === 'object') {
      const seen = new Set<string>();
      for (const p of n.children ?? []) {
        const k = p.children?.[0];
        if (!k) continue;
        if (seen.has(k.value)) duplicates.push({ key: String(k.value), line: lineAt(text, k.offset) });
        seen.add(k.value);
      }
    }
    n?.children?.forEach(visit);
  };
  visit(tree);
  return {
    value, error, duplicates,
    line(pointer) {
      let n: Node | undefined = tree;
      for (const seg of pointer) {
        if (n?.type === 'object') n = n.children?.findLast(p => p.children?.[0]?.value === seg)?.children?.[1];
        else if (n?.type === 'array' && typeof seg === 'number') n = n.children?.[seg];
        else return undefined;
      }
      return n ? lineAt(text, n.offset) : undefined;
    },
  };
}

export const pointerOf = (segs: (string | number)[]) => segs.map(s => '/' + String(s).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
