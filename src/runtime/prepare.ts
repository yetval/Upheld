import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { BASE_IMAGE, cliImage, docker, imageLabel, KEY_FINGERPRINT, KEY_URL, LABEL, RELEASES, SetupError, validVersion, workerFiles, workerImage } from './image.ts';

const exec = promisify(execFile);

async function fetchTo(url: string, file: string) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new SetupError(`Download failed (${res.status}): ${url}`);
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(file));
}

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

async function verifySignature(dir: string) {
  const home = path.join(dir, 'gnupg');
  fs.mkdirSync(home, { mode: 0o700 });
  const gpg = (args: string[]) => exec('gpg', ['--homedir', home, '--batch', ...args]).catch((e: NodeJS.ErrnoException) => {
    throw new SetupError(e.code === 'ENOENT' ? 'gpg is required to verify the release. Install GnuPG and retry.' : 'The release signature did not verify.');
  });
  await gpg(['--import', path.join(dir, 'claude-code.asc')]);
  const { stdout } = await gpg(['--status-fd', '1', '--verify', path.join(dir, 'manifest.json.sig'), path.join(dir, 'manifest.json')]);
  if (!new RegExp(`^\\[GNUPG:\\] VALIDSIG ${KEY_FINGERPRINT} `, 'm').test(stdout)) throw new SetupError('The release was signed by an unexpected key.');
}

/** The only step that uses the network. No project data is involved. */
export async function prepare(version: string, opts: { releaseDir?: string; log: (s: string) => void }): Promise<void> {
  if (!validVersion(version)) throw new SetupError('Give an exact version such as 2.1.357.');
  const arch = await docker(['version', '--format', '{{.Server.Arch}}']);
  const platform = arch === 'arm64' ? 'linux-arm64' : arch === 'amd64' ? 'linux-x64' : null;
  if (!platform) throw new SetupError(`Unsupported Docker architecture: ${arch}`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-setup-test-'));
  try {
    if ((await imageLabel(cliImage(version), `${LABEL}.version`)) !== version) {
      const get = async (url: string, name: string) => {
        const target = path.join(dir, name);
        if (opts.releaseDir) fs.copyFileSync(path.join(opts.releaseDir, name), target, fs.constants.COPYFILE_FICLONE);
        else await fetchTo(url, target);
      };
      opts.log(`Downloading and verifying Claude Code ${version} (${platform})`);
      await Promise.all([
        get(KEY_URL, 'claude-code.asc'),
        get(`${RELEASES}/${version}/manifest.json`, 'manifest.json'),
        get(`${RELEASES}/${version}/manifest.json.sig`, 'manifest.json.sig'),
        get(`${RELEASES}/${version}/${platform}/claude`, 'claude'),
      ]);
      await verifySignature(dir);
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      const want = manifest.platforms?.[platform]?.checksum;
      if (manifest.version !== version || typeof want !== 'string' || want !== (await sha256(path.join(dir, 'claude'))))
        throw new SetupError('The release checksum did not match its signed manifest.');
      const ctx = path.join(dir, 'cli');
      fs.mkdirSync(ctx);
      fs.renameSync(path.join(dir, 'claude'), path.join(ctx, 'claude'));
      fs.chmodSync(path.join(ctx, 'claude'), 0o755);
      fs.writeFileSync(path.join(ctx, 'Dockerfile'),
        `FROM ${BASE_IMAGE}\nCOPY claude /usr/local/bin/claude\nLABEL ${LABEL}.version="${version}" ${LABEL}.checksum="${want}"\n`);
      opts.log('Building the CLI image');
      await docker(['build', '-q', '-t', cliImage(version), ctx], 600_000);
    }
    const files = workerFiles();
    const ctx = path.join(dir, 'worker');
    fs.mkdirSync(ctx);
    fs.copyFileSync(files.worker, path.join(ctx, 'worker.mjs'));
    fs.copyFileSync(files.recorder, path.join(ctx, 'recorder.mjs'));
    fs.writeFileSync(path.join(ctx, 'Dockerfile'),
      `FROM ${cliImage(version)}\nCOPY worker.mjs recorder.mjs /opt/ast/\nLABEL ${LABEL}.worker="${files.hash}"\nUSER 1000:1000\nWORKDIR /work\nENTRYPOINT ["/usr/local/bin/node","/opt/ast/worker.mjs"]\n`);
    await docker(['build', '-q', '-t', workerImage(version), ctx], 120_000);
    const observed = await docker(['run', '--rm', '--network', 'none', '--pull', 'never', '--entrypoint', '/usr/local/bin/claude', workerImage(version), '--version']);
    if (!observed.startsWith(`${version} `)) throw new SetupError(`The image reports "${observed.slice(0, 60)}", not ${version}.`);
    opts.log(`Ready: ${workerImage(version)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
