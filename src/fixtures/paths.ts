/** True for a plain relative path that stays inside its root. */
export function safeRelative(p: string): boolean {
  if (!p || p.length > 1024 || p.startsWith('/') || p.startsWith('~') || /[\0-\x1f\\]/.test(p)) return false;
  return p.split('/').every(s => s !== '' && s !== '.' && s !== '..');
}
