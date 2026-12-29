/**
 * What the launcher of the runtime trial (poc/runtime-a/bin/confine.sh) leaves to a program that
 * does whatever it likes. In place of the Agent SDK it starts a shell, which knows no rule of ours:
 * what fails here fails by the kernel. Part of `pnpm poc:a`, not of the gate: it needs Linux and
 * the right to make namespaces.
 */
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';

const LAUNCHER = resolve(import.meta.dirname, '../../poc/runtime-a/bin/confine.sh');
const CANARY = 'canary-of-the-parent';

function runDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'aibos-confine-'));
  for (const one of ['root', 'session/work']) mkdirSync(join(directory, one), { recursive: true });
  writeFileSync(join(directory, 'model.sock'), '');
  writeFileSync(join(directory, 'env'), 'HOME=/session/home\nGIVEN=yes\n');
  return directory;
}

/** Runs `script` in the place of the program, or another program with arguments. */
function inside(script: string, directory = runDirectory()): SpawnSyncReturns<string> {
  return spawnSync(LAUNCHER, [directory, '/bin/bash', '-c', script], {
    encoding: 'utf8',
    env: { ...process.env, SECRET_OF_PARENT: CANARY },
  });
}

/** The processes of this machine that hold `mark` in their command line. */
const marked = (mark: string): number[] =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .filter((pid) => {
      try {
        return (
          pid !== process.pid && readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8').includes(mark)
        );
      } catch {
        return false;
      }
    });

async function untilNone(mark: string): Promise<number[]> {
  for (let tries = 0; tries < 100 && marked(mark).length > 0; tries++) await pause(20);
  return marked(mark);
}

/** Two processes that would stay for ever, one of them away from its parent, and one that waits. */
const lingering = (mark: string) =>
  `mark=${mark}; ( ( kill -STOP $BASHPID ) & ); ( kill -STOP $BASHPID ) & echo started; wait`;

const started: number[] = [];
afterEach(() => {
  // Only what a test of this file started and did not see end.
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It has ended.
    }
  }
});

describe('a program that does what it likes, under the launcher', () => {
  it('sees its own files and none of this machine', () => {
    const { stdout, stderr } = inside('echo /* /session/* /etc/* /home/* /root/*');
    expect(stderr).toBe('');
    expect(stdout.trim()).toBe(
      '/agent /dev /lib /lib64 /model.sock /proc /session /session/work /etc/* /home/* /root/*',
    );
  });

  it('writes in its session and nowhere else', () => {
    const directory = runDirectory();
    // Names that are not there. What is there is only asked about: were it writable, a try would
    // change this machine.
    const { stdout } = inside(
      'echo mine >/session/work/file; for p in /x /lib64/x /dev/x; do { : >$p; } 2>/dev/null && echo "wrote $p"; done; while read -r line; do echo "$line"; done </proc/self/mountinfo',
      directory,
    );
    expect(stdout).not.toContain('wrote');
    const writable = stdout
      .trim()
      .split('\n')
      .map((line) => line.split(' '))
      .flatMap(([, , , , place = '', how = '']) => (how.startsWith('ro') ? [] : [place]));
    expect(writable).toEqual(['/session']);
    // Nor does what it writes there reach the disk of this machine.
    expect(readdirSync(join(directory, 'session/work'))).toEqual([]);
  });

  it('cannot change the mode of a device, which is the one of this machine', () => {
    for (const device of ['/dev/null', '/dev/zero', '/dev/urandom']) {
      // To the mode it has: were it allowed, nothing would change.
      const mode = (statSync(device).mode & 0o777).toString(8);
      const { status, stderr } = spawnSync(
        LAUNCHER,
        [runDirectory(), '/usr/bin/chmod', mode, device],
        { encoding: 'utf8' },
      );
      expect(stderr).toContain('Read-only file system');
      expect(status).not.toBe(0);
    }
    // They still work.
    const { stdout } = inside('echo x >/dev/null && read -r -N 4 _ </dev/urandom && echo works');
    expect(stdout).toBe('works\n');
  });

  it('fills its own memory and not the disk', () => {
    const { stdout, stderr } = inside(
      'printf -v chunk "%1048576s" x; for i in {1..80}; do echo "$chunk" >>/session/work/big || { echo "full at $i"; break; }; done',
    );
    expect(stderr).toContain('No space left on device');
    expect(Number(/full at (\d+)/.exec(stdout)?.[1])).toBeLessThanOrEqual(64);
  });

  it('sends no signal to whoever started it, nor to another session', async () => {
    // One process group, as a server and its sessions have it; away from the group of this test.
    const other = `trap 'echo "hit: another session"' USR1; echo ready; for i in {1..40}; do read -r -t 0.05 _ || true; done; echo "the other ends"`;
    const attack = `trap '' USR1; kill -USR1 0; kill -USR1 -- -1; kill -USR1 -- -$$; echo tried`;
    const server = `
      trap 'echo "hit: the server"' USR1
      sleep 100 | "$1" "$2" /bin/bash -c "$4" &
      sleep 0.6
      "$1" "$3" /bin/bash -c "$5"
      sleep 0.3
      echo "the server goes on"`;
    const args = ['-c', server, '-', LAUNCHER, runDirectory(), runDirectory(), other, attack];
    const child = spawn('/bin/bash', args, {
      detached: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let said = '';
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString();
    });
    await once(child, 'exit');
    // The whole group, which is this test's own.
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    expect(said).toContain('ready');
    expect(said).toContain('tried');
    expect(said).toContain('the server goes on');
    expect(said).not.toContain('hit');
  });

  it('has the environment it was given and nothing of ours', () => {
    const { stdout } = inside(
      'while IFS= read -r -d "" one; do echo "$one"; done </proc/self/environ',
    );
    expect(stdout.trim().split('\n').sort()).toEqual(['GIVEN=yes', 'HOME=/session/home']);
    // The same question without the launcher finds the canary: it is a real one.
    const bare = spawnSync('/bin/bash', ['-c', 'echo "$SECRET_OF_PARENT"'], {
      encoding: 'utf8',
      env: { SECRET_OF_PARENT: CANARY },
    });
    expect(bare.stdout.trim()).toBe(CANARY);
  });

  it('has no privilege, no process but its own, and no open file of ours', () => {
    const { stdout } = inside(
      'while read -r name value; do [ "$name" = CapEff: ] && echo "$value"; done </proc/self/status; echo /proc/[0-9]*; echo /proc/self/fd/*',
    );
    const [capabilities, processes, files] = stdout.trim().split('\n');
    expect(capabilities).toBe('0000000000000000');
    expect(processes).toBe('/proc/1');
    // The standard three, and the directory that is being read.
    expect(files?.split(' ').length).toBeLessThanOrEqual(4);
  });

  it('cannot make a namespace, by which it would win privileges back', () => {
    const attempt = (launcher: string, ...first: string[]) =>
      spawnSync(launcher, [...first, '/usr/bin/unshare', '--user', '/proc/self/exe', '--version'], {
        encoding: 'utf8',
      });
    const confined = attempt(LAUNCHER, runDirectory());
    expect(confined.stderr).toContain('unshare failed: Operation not permitted');
    expect(confined.status).not.toBe(0);
    expect(spawnSync('/usr/bin/unshare', ['--user', '/usr/bin/unshare', '--version']).status).toBe(
      0,
    );
  });

  it('reaches no server of this machine, and no other', async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const connect = `for to in tcp/127.0.0.1/${String(port)} tcp/1.1.1.1/443 udp/1.1.1.1/53; do { echo x >/dev/$to; } 2>/dev/null && echo "reached $to"; done; true`;
    const attempt = async (command: string, args: string[]) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'] });
      let said = '';
      child.stdout.on('data', (chunk: Buffer) => {
        said += chunk.toString();
      });
      await once(child, 'close');
      return said;
    };
    expect(await attempt(LAUNCHER, [runDirectory(), '/bin/bash', '-c', connect])).toBe('');
    expect(connections).toBe(0);
    // Without the launcher the first of them is reached.
    const [first] = connect.split(' tcp/1.1.1.1');
    const local = `${String(first)}; do echo x >/dev/$to && echo "reached $to"; done`;
    expect(await attempt('/bin/bash', ['-c', local])).toContain('reached');
    expect(connections).toBe(1);
    server.close();
  });

  it.each(['the launcher is killed', 'whoever started it is killed'])(
    'leaves no process behind when %s',
    async (how) => {
      const mark = `lingering-${String(Math.random()).slice(2)}`;
      const directory = runDirectory();
      const args = [directory, '/bin/bash', '-c', lingering(mark)];
      const direct = how === 'the launcher is killed';
      const child = direct
        ? spawn(LAUNCHER, args, { stdio: ['ignore', 'pipe', 'inherit'] })
        : spawn('/bin/bash', ['-c', '"$@" & wait', '-', LAUNCHER, ...args], {
            stdio: ['ignore', 'pipe', 'inherit'],
          });
      await Promise.race([once(child.stdout, 'data'), once(child, 'close')]);
      const running = marked(mark);
      started.push(...running);
      // The launcher and what it started, the loop that left its parent among them.
      expect(running.length).toBeGreaterThanOrEqual(3);
      child.kill('SIGKILL');
      expect(await untilNone(mark)).toEqual([]);
    },
  );

  it('does not start when the session cannot be set up', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aibos-confine-'));
    const { status, stdout } = spawnSync(LAUNCHER, [directory, '/bin/bash', '-c', 'echo ran'], {
      encoding: 'utf8',
    });
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
    expect(existsSync(join(directory, 'root'))).toBe(false);
  });
});
