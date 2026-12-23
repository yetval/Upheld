import fs from 'node:fs';
import path from 'node:path';
import { Command, InvalidArgumentError, Option } from 'commander';
import { DEFAULT_CLAUDE_VERSION } from '../adapters/claude/launch.ts';
import { Kind, Report, Scope } from '../evidence/types.ts';
import { renderReport, renderScan, safe } from '../output/text.ts';
import { prepare } from '../runtime/prepare.ts';
import { scan, test, toolVersion } from './run.ts';

const list = <T extends string>(allowed: readonly T[]) => (v: string): T[] => {
  const items = v.split(',').map(s => s.trim()).filter(Boolean) as T[];
  const bad = items.find(i => !allowed.includes(i));
  if (bad || !items.length) throw new InvalidArgumentError(`Choose from ${allowed.join(', ')}.`);
  return [...new Set(items)];
};
const int = (min: number, max: number) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new InvalidArgumentError(`Give a whole number from ${min} to ${max}.`);
  return n;
};
const version = (v: string) => { if (!/^\d+\.\d+\.\d+$/.test(v)) throw new InvalidArgumentError('Give an exact version such as 2.1.357.'); return v; };

/** Refuses to touch a file that was read as input, and to replace anything unless asked. */
function writeOut(file: string, text: string, inputs: Set<string>, force: boolean) {
  const target = path.join(fs.realpathSync(path.dirname(path.resolve(file))), path.basename(file));
  if (inputs.has(target)) throw new Error('--out points at one of the files being tested.');
  try { fs.writeFileSync(target, text, { flag: force ? 'w' : 'wx' }); }
  catch (e) { throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`${file} already exists. Use --force to replace it.`) : e; }
}

const program = new Command('agent-setup-test').version(toolVersion()).description('Shows whether Claude Code applied each part of your setup.').exitOverride();
const scopes = () => new Option('--scope <list>', 'project, local, user').default(['project', 'local'], 'project,local').argParser(list(Scope.options));
const claude = () => new Option('--claude-version <exact>', 'exact Claude Code version').default(DEFAULT_CLAUDE_VERSION).argParser(version);
const output = (c: Command) => c.option('--json', 'print JSON').option('--out <path>', 'write the JSON to a file').option('--force', 'let --out replace an existing file');

program.command('prepare').description('Download, verify and build the pinned Claude Code image. The only step that uses the network.')
  .addOption(claude()).option('--release-dir <path>', 'use release files already downloaded; they are still verified')
  .action(async o => { await prepare(o.claudeVersion, { releaseDir: o.releaseDir, log: s => console.error(s) }); });

output(program.command('scan').argument('[dir]', 'project folder', '.').description('List what would be tested. Needs neither Docker nor Claude Code.').addOption(scopes()))
  .action((dir, o) => {
    const { inv, probes, notes } = scan(dir, o.scope);
    const json = () => JSON.stringify({ schemaVersion: 1, toolVersion: toolVersion(), scopes: { selected: inv.scopes, omitted: inv.omittedScopes },
      items: probes.map(({ run, ...p }) => ({ ...p, plan: typeof run === 'function' || run.reason === 'NOT_RUN' ? 'test' : { status: run.status, reason: run.reason, summary: run.summary } })), notes }, null, 2) + '\n';
    if (o.out) writeOut(o.out, json(), inv.read, o.force);
    process.stdout.write(o.json ? json() : renderScan(inv, probes, notes));
  });

output(program.command('test').argument('[dir]', 'project folder', '.').description('Run each supported check in an offline container.').addOption(scopes()).addOption(claude()))
  .addOption(new Option('--only <list>', Kind.options.join(', ')).argParser(list(Kind.options)))
  .addOption(new Option('--timeout <seconds>', 'deadline for each run').default(30).argParser(int(1, 600)))
  .addOption(new Option('--concurrency <n>', 'containers at once').default(3).argParser(int(1, 8)))
  .option('--strict', 'treat skipped checks as a gap').option('--verbose', 'show evidence, locations and omissions')
  .action(async (dir, o) => {
    const { report, read } = await test({ dir, scopes: o.scope, only: o.only ?? null, version: o.claudeVersion, timeoutMs: o.timeout * 1000, strict: Boolean(o.strict), concurrency: o.concurrency });
    const json = JSON.stringify(Report.parse(report), null, 2) + '\n';
    if (o.out) writeOut(o.out, json, read, o.force);
    process.stdout.write(o.json ? json : renderReport(report, { color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR, verbose: Boolean(o.verbose) }));
    process.exitCode = report.exitCode;
  });

program.parseAsync().catch(e => {
  if (e?.code?.startsWith?.('commander.')) { process.exitCode = e.exitCode === 0 ? 0 : 2; return; }
  console.error(safe(e instanceof Error ? e.message : String(e)));
  process.exitCode = 2;
});
