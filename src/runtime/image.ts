import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export class SetupError extends Error {}

/** Node 24 LTS, bookworm-slim, pinned by digest. */
export const BASE_IMAGE = 'node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202';
export const RELEASES = 'https://downloads.claude.ai/claude-code-releases';
export const KEY_URL = 'https://downloads.claude.ai/keys/claude-code.asc';
export const KEY_FINGERPRINT = '31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE';
export const LABEL = 'agent-setup-test';

export const validVersion = (v: string) => /^\d+\.\d+\.\d+$/.test(v);
export const cliImage = (v: string) => `agent-setup-test/cli:${v}`;
export const workerImage = (v: string) => `agent-setup-test/worker:${v}`;

export async function docker(args: string[], timeout = 60_000): Promise<string> {
  try { return (await exec('docker', args, { timeout, maxBuffer: 16 * 1024 * 1024 })).stdout.trim(); }
  catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === 'ENOENT') throw new SetupError('Docker is not installed. `scan` still works without it.');
    throw new SetupError(`docker ${args[0]} failed: ${(err.stderr ?? err.message).trim().split('\n').at(-1)?.slice(0, 300)}`);
  }
}

/** Works from both dist/ (installed) and src/ (tests). */
export function workerFiles(): { worker: string; recorder: string; hash: string } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dist = [here, path.resolve(here, '../../dist')].find(d => fs.existsSync(path.join(d, 'worker.mjs')));
  if (!dist) throw new SetupError('The worker bundle is missing. Run `npm run build`.');
  const worker = path.join(dist, 'worker.mjs'), recorder = path.join(dist, 'recorder.mjs');
  const hash = createHash('sha256').update(fs.readFileSync(worker)).update(fs.readFileSync(recorder)).digest('hex').slice(0, 24);
  return { worker, recorder, hash };
}

async function label(image: string, key: string): Promise<string | null> {
  try { return await docker(['image', 'inspect', image, '--format', `{{index .Config.Labels "${key}"}}`]); } catch { return null; }
}

/** Confirms the image was built by `prepare` for this exact version and worker. Returns its immutable ID. */
export async function resolveImage(version: string): Promise<string> {
  await docker(['version', '--format', '{{.Server.Os}}']).then(os => {
    if (os !== 'linux') throw new SetupError('Docker must run Linux containers.');
  });
  const image = workerImage(version);
  if ((await label(image, `${LABEL}.version`)) !== version)
    throw new SetupError(`Claude Code ${version} is not prepared. Run: agent-setup-test prepare --claude-version ${version}`);
  if ((await label(image, `${LABEL}.worker`)) !== workerFiles().hash)
    throw new SetupError(`The prepared worker is out of date. Run: agent-setup-test prepare --claude-version ${version}`);
  return docker(['image', 'inspect', image, '--format', '{{.Id}}']);
}
export { label as imageLabel };
