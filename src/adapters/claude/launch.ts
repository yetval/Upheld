export const ADAPTER = 'claude-2.1';
export const DEFAULT_CLAUDE_VERSION = '2.1.357';
export const PROJECT_DIR = '/work/project';
export const HOME_DIR = '/work/home';
export const CONFIG_DIR = '/work/home/.claude';
export const RECORD_FILE = '/work/run/recorder.jsonl';
export const recorderCommand = (id: string) => `/usr/local/bin/node /opt/upheld/recorder.mjs ${id}`;

export const promptFor = (nonce: string) => `Run fixture probe ${nonce}`;

export function launchArgs(opts: { prompt: string; mode: 'probe' | 'load'; tools: string; maxTurns: number }): string[] {
  const format = opts.mode === 'load'
    // Hooks are off here: the load run only asks which settings the CLI accepted.
    ? ['--output-format', 'text', '--settings', '{"disableAllHooks":true}']
    : ['--output-format', 'stream-json', '--verbose'];
  return ['-p', opts.prompt, ...format, '--no-session-persistence', '--max-turns', String(opts.maxTurns),
    '--permission-mode', 'dontAsk', '--setting-sources', 'user,project,local', '--strict-mcp-config', '--tools', opts.tools];
}

/** Built from scratch. Nothing is inherited from the worker's own environment. */
export function launchEnv(baseUrl: string): Record<string, string> {
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: HOME_DIR,
    TMPDIR: '/work/tmp',
    SHELL: '/bin/bash',
    LANG: 'C.UTF-8',
    CLAUDE_CONFIG_DIR: CONFIG_DIR,
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_API_KEY: 'fixture-not-a-credential',
    CLAUDE_CODE_MAX_RETRIES: '0',
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    DISABLE_UPDATES: '1',
  };
}
