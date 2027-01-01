/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { connectionEnd, endConnection, MachineFault } from './transport.mjs';

// The only file that knows GitHub Codespaces. Everything else needs just Git, SSH and a folder on a Linux machine.
const HOST = 'classifarr-remote-check', FOLDER = '.classifarr-checks';
const START_MS = 120_000, PREPARE_MS = 600_000;
const run = promisify(execFile);

// A GITHUB_TOKEN made for something else would hide the account that gh is signed in with.
const environment = () => { const { GITHUB_TOKEN: _token, ...rest } = process.env; return rest; };
const quoted = text => `'${text.replaceAll("'", "'\\''")}'`;
const forward = file => file.replaceAll('\\', '/');

function findProgram(program) {
  // Windows has two SSH programs; Git brings one that cannot start the connection of gh.
  if (process.platform === 'win32' && program.startsWith('ssh')) return path.join(process.env.SystemRoot, 'System32', 'OpenSSH', `${program}.exe`);
  return execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [program], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0];
}

async function askGitHub(method, route) {
  const { stdout } = await run('gh', ['api', '--method', method, route], { env: environment(), windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout ? JSON.parse(stdout) : null;
}

function explain(error) {
  const text = (error.stderr || error.message).trim();
  if (/HTTP 402|payment required/i.test(text)) return 'GitHub does not start the machine: the included hours of this month are used up. Nothing is charged.';
  if (/codespace"? scope|HTTP 403/i.test(text)) return 'The GitHub command line tool lacks the codespace permission (gh auth refresh --scopes codespace).';
  return `GitHub did not answer as expected: ${text}`;
}

const makeSshKey = file => run(findProgram('ssh-keygen'), ['-q', '-t', 'ed25519', '-N', '', '-C', HOST, '-f', file], { windowsHide: true });

/** Installs the project's Node and npm versions and a Git store on the machine. */
async function prepareOverSsh(machine, { versions, origin }) {
  const child = machine.ssh(['sh', '-s', '--', versions.node, versions.npm, origin]);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-2000); });
  const limit = setTimeout(() => endConnection(child), PREPARE_MS);
  child.stdin.on('error', () => {});
  child.stdin.end(readFileSync(path.join(import.meta.dirname, 'prepare-machine.sh'), 'utf8').replaceAll('\r', ''));
  const code = await connectionEnd(child).catch(error => { throw new MachineFault(error.message); }).finally(() => clearTimeout(limit));
  if (code !== 0) throw new MachineFault(`The machine could not be prepared: ${output.trim()}`);
}

/**
 * Connects to the Codespace of a private repository that is used for nothing else. It never creates one. With
 * `start: false` a machine that is switched off stays off, and the answer is null.
 */
export async function connectCodespace({
  repository, stateFolder, versions, origin, start = true, say = () => {}, startMs = START_MS, lookMs = 2000,
  api = askGitHub, find = findProgram, makeKey = makeSshKey, prepare = prepareOverSsh,
}) {
  const ask = async (method, route) => { try { return await api(method, route); } catch (error) { throw new MachineFault(explain(error), { cause: error }); } };
  const { codespaces } = await ask('GET', 'user/codespaces?per_page=100');
  const mine = codespaces.filter(item => item.repository.full_name.toLowerCase() === repository.toLowerCase());
  const chosen = mine.find(item => item.state === 'Available') ?? mine[0];
  if (!chosen) throw new MachineFault(`There is no Codespace for ${repository}.`);
  const route = `user/codespaces/${chosen.name}`;
  if (chosen.state !== 'Available') {
    if (!start) return null;
    say('Switching the machine on');
    await ask('POST', `${route}/start`);
    for (const end = Date.now() + startMs; (await ask('GET', route)).state !== 'Available'; await sleep(lookMs)) {
      if (Date.now() > end) throw new MachineFault(`The machine did not start within ${Math.round(startMs / 1000)} seconds.`);
    }
  }

  const key = path.join(stateFolder, 'key'), config = path.join(stateFolder, 'ssh-config'), record = path.join(stateFolder, 'prepared.json');
  mkdirSync(stateFolder, { recursive: true });
  if (!existsSync(key)) await makeKey(key);
  // Own settings and an own key: personal SSH settings stay unread, and no password manager is asked.
  writeFileSync(config, [
    `Host ${HOST}`, 'User codespace',
    `ProxyCommand "${forward(find('gh'))}" codespace ssh --codespace ${chosen.name} --stdio -- -i "${forward(key)}"`,
    `IdentityFile "${forward(key)}"`, 'IdentitiesOnly yes', 'IdentityAgent none', 'BatchMode yes',
    // The connection runs inside the signed-in tunnel of gh, which has its own protection.
    'StrictHostKeyChecking no', `UserKnownHostsFile ${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, 'LogLevel ERROR',
    'ServerAliveInterval 15', 'ServerAliveCountMax 4',
  ].map((line, index) => (index ? `  ${line}` : line)).join('\n') + '\n');

  const sshPath = find('ssh'), tools = `"$HOME/${FOLDER}/node-${versions.node}-npm-${versions.npm}/bin/node"`;
  const machine = {
    name: `Codespace ${chosen.name}`, cores: chosen.machine?.cpus ?? 4, root: FOLDER, storeUrl: `${HOST}:${FOLDER}/store.git`,
    gitEnvironment: { GIT_SSH_COMMAND: `"${forward(sshPath)}" -F "${forward(config)}"`, GIT_SSH_VARIANT: 'ssh', GITHUB_TOKEN: undefined },
    ssh: words => spawn(sshPath, ['-F', config, '-T', HOST, words.map(quoted).join(' ')], { env: environment(), windowsHide: true }),
    spawn: (program, args) => spawn(sshPath, ['-F', config, '-T', HOST, `exec ${program === 'node' ? tools : quoted(program)} ${args.map(quoted).join(' ')}`], { env: environment(), windowsHide: true }),
    prepare: () => prepare(machine, { versions, origin }),
    stop: () => ask('POST', `${route}/stop`),
  };
  const state = JSON.stringify({ machine: chosen.name, ...versions });
  if (!existsSync(record) || readFileSync(record, 'utf8') !== state) {
    say('Preparing the machine; this happens once');
    await machine.prepare();
    writeFileSync(record, state);
  }
  return machine;
}
