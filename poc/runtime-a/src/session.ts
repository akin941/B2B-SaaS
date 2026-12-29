// The directory and the process of one run. The process sees the directory as /session and nothing
// else of this machine (bin/confine.sh); both are gone when the run ends.
import type { Message } from '@aibos/ai-ports';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { apiMessage } from './mapping.ts';
import { PROGRAM_VERSION, SDK_VERSION } from './sdk.ts';

/** Where the program works, as it sees it. */
const WORK = '/session/work';
/** Where it looks for the record of a session that worked there. */
const RECORDS = 'session/config/projects/-session-work';
const EXIT_MS = 5000;

/**
 * What the program needs to run at all, and the same tools in every request as the other arm. The
 * key is a placeholder, the relay has the real one. With `SWITCHES` this is its whole environment.
 */
export const environment = (maxOutputTokens: number): Readonly<Record<string, string>> => ({
  HOME: '/session/home',
  CLAUDE_CONFIG_DIR: '/session/config',
  TMPDIR: '/session/tmp',
  // The only way to an IP network. The address is never looked up: a name that cannot exist says so.
  ANTHROPIC_UNIX_SOCKET: '/model.sock',
  ANTHROPIC_BASE_URL: 'http://model.invalid',
  ANTHROPIC_API_KEY: 'placeholder',
  CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
  CLAUDE_AGENT_SDK_VERSION: SDK_VERSION,
  ENABLE_TOOL_SEARCH: 'false',
  CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
  CLAUDE_CODE_DISABLE_THINKING: '1',
  CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
  CLAUDE_CODE_MAX_RETRIES: '2',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
});

/** What the program does beside the conversation, switched off. It is asked to; it is not made to. */
export const SWITCHES: Readonly<Record<string, string>> = Object.freeze({
  // No traffic but the conversation.
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  DISABLE_AUTOUPDATER: '1',
  DISABLE_UPDATES: '1',
  DISABLE_INSTALLATION_CHECKS: '1',
  CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
  ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  // It asks the model for a title of the session.
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
  // Nothing from files, and nothing kept.
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_POLICY_SKILLS: '1',
  CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1',
  CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: '1',
  // `@/path` in a user's text reads that file, also with every tool off.
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
  // No agents beside the one, and no work that goes on after it.
  CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  // The port has no event for a compaction.
  DISABLE_COMPACT: '1',
});

/**
 * Our record in the form in which the program keeps its sessions, which it does not document. It
 * takes entries that hold no more than this.
 */
function sessionRecord(sessionId: string, model: string, messages: readonly Message[]): string {
  let parentUuid: string | null = null;
  let entries = '';
  for (const [index, message] of messages.entries()) {
    const said = apiMessage(message);
    if (said === null) continue;
    const uuid = randomUUID();
    const answer = {
      id: `msg_${String(index)}`,
      type: 'message',
      model,
      stop_reason: message.role === 'assistant' && message.toolCalls ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    };
    entries += `${JSON.stringify({
      type: said.role,
      uuid,
      parentUuid,
      sessionId,
      isSidechain: false,
      timestamp: new Date(index * 1000).toISOString(),
      cwd: WORK,
      version: PROGRAM_VERSION,
      message: said.role === 'assistant' ? { ...answer, ...said } : said,
    })}\n`;
    parentUuid = uuid;
  }
  return entries;
}

export interface Session {
  readonly directory: string;
  /** Where the relay listens. */
  readonly socket: string;
  readonly work: string;
  /** Writes what came before, for a session to be resumed. `undefined`: nothing came before. */
  remember(model: string, messages: readonly Message[]): Promise<string | undefined>;
  /** Removes what `remember` wrote, once the program has its own copy. */
  forget(): Promise<void>;
  /** Ends every process of the run and removes the directory. False if something is left. */
  close(): Promise<boolean>;
}

const numbers = (text: string) => text.split(/\s+/).filter(Boolean).map(Number);

/** The processes that were started for this directory: it is an argument of theirs, and random. */
async function startedFor(directory: string): Promise<number[]> {
  const all = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const lines = await Promise.all(
    all.map((pid) => readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')),
  );
  return all.filter((_, index) => lines[index]?.split('\0').includes(directory)).map(Number);
}

/** Whether the process has ended, waited for or not. */
async function hasEnded(pid: number): Promise<boolean> {
  try {
    const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8');
    // The state stands behind the name, which may hold anything.
    return /^\) [ZX]/.test(stat.slice(stat.lastIndexOf(')')));
  } catch {
    return true;
  }
}

/**
 * Kills the launcher and what it has started. The kernel ends the first process of a PID namespace
 * after all others in it, so that waiting for that one is waiting for all. Looked for again until
 * nothing is found: a launcher that is killed while it starts may leave a child behind.
 */
async function endProcesses(directory: string): Promise<void> {
  const deadline = performance.now() + EXIT_MS;
  for (;;) {
    const launchers = await startedFor(directory);
    if (launchers.length === 0) return;
    const children = await Promise.all(
      launchers.map((pid) => {
        const path = `/proc/${String(pid)}/task/${String(pid)}/children`;
        return readFile(path, 'utf8').then(numbers, () => []);
      }),
    );
    const all = [...new Set([...launchers, ...children.flat()])];
    for (const pid of all) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // It has just ended.
      }
    }
    for (const pid of all) {
      while (!(await hasEnded(pid))) {
        if (performance.now() > deadline) throw new Error('a process of the run did not end');
        await pause(5);
      }
    }
  }
}

export async function openSession(
  parent: string,
  variables: Readonly<Record<string, string>>,
): Promise<Session> {
  const directory = await mkdtemp(join(await realpath(parent), 'aibos-run-'));
  for (const one of ['root', 'session/home', 'session/config', 'session/tmp', 'session/work']) {
    await mkdir(join(directory, one), { recursive: true });
  }
  const lines = Object.entries(variables).map(([name, value]) => `${name}=${value}\n`);
  await writeFile(join(directory, 'env'), lines.join(''));
  return {
    directory,
    socket: join(directory, 'model.sock'),
    work: join(directory, 'session/work'),
    async remember(model, messages) {
      if (messages.length === 0) return undefined;
      const sessionId = randomUUID();
      await mkdir(join(directory, RECORDS), { recursive: true });
      const entries = sessionRecord(sessionId, model, messages);
      await writeFile(join(directory, RECORDS, `${sessionId}.jsonl`), entries);
      return sessionId;
    },
    forget: () => rm(join(directory, RECORDS), { recursive: true, force: true }),
    async close() {
      const deadline = performance.now() + EXIT_MS;
      for (;;) {
        try {
          await endProcesses(directory);
          // Made above, by a name nobody chose; a link inside is removed, not followed.
          await rm(directory, { recursive: true, force: true });
          return true;
        } catch {
          // The launcher was just starting, and has written something meanwhile. Now it is seen.
          if (performance.now() > deadline) return false;
          await pause(20);
        }
      }
    },
  };
}
