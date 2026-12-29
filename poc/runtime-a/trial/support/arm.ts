// Arm A for the driver of poc/common: the adapter with the real Agent SDK.
import type { Arm } from '@aibos/poc-common/driving';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRuntimeOf,
  partsOf,
  type AOptions,
  type Flaws,
  type Traffic,
} from '../../src/runtime.ts';

export const SDK_DIRECTORY = process.env['AIBOS_AGENT_SDK_DIR'] ?? '';

const PREFIX = 'mcp__aibos__';

/** The launcher after the decoys were laid into the session. */
const PLANTING = join(import.meta.dirname, 'plant-and-confine.sh');
/** The launcher for the red controls: the barriers are open for what a test has planted. */
export const OPENED = join(import.meta.dirname, 'opened.sh');

interface Block {
  readonly type?: string;
  readonly id?: string;
  readonly name?: string;
  readonly tool_use_id?: string;
  readonly is_error?: boolean;
}

/** Tools that the runtime ran by itself: a call that is not ours, and a result that is no error. */
export function ranByItself(traffic: readonly Traffic[]): string[] {
  const blocks = traffic.flatMap((one) =>
    'request' in one
      ? one.request.messages.flatMap(
          ({ content }) => (Array.isArray(content) ? content : []) as Block[],
        )
      : [],
  );
  const refused = new Set(blocks.flatMap((b) => (b.is_error === true ? [b.tool_use_id] : [])));
  const answered = new Set(blocks.map((b) => b.tool_use_id));
  const ran = blocks.filter(
    ({ type, id, name = '' }) =>
      type === 'tool_use' && !name.startsWith(PREFIX) && answered.has(id) && !refused.has(id),
  );
  return [...new Set(ran.map(({ name = '' }) => name))];
}

export interface Making {
  readonly flaws?: Flaws;
  readonly launcher?: string;
}

/**
 * Every tool of the runtime is on and allowed, and its words go to the model unread. The files and
 * the network of this machine are still not there.
 */
export const UNRESTRICTED: Making = {
  launcher: OPENED,
  flaws: {
    allowsEverything: true,
    // Without it the runtime puts a note on its token budget behind the results, and the scripts of
    // the scenarios look for a result in the last message. It holds nothing back here but `@/path`.
    variables: { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' },
  },
};

const ownDirectory = (): string => {
  const runs = join(mkdtempSync(join(tmpdir(), 'aibos-opened-')), 'runs');
  mkdirSync(runs);
  return runs;
};

export const aArm = ({ flaws = {}, launcher }: Making = {}): Arm => ({
  names: {
    toScript: (wire) =>
      wire.startsWith(PREFIX) ? wire.slice(PREFIX.length).replaceAll('__', '.') : wire,
    // Only a name of ours has a dot: the fake model calls a built-in tool by its own name.
    toWire: (script) =>
      script.includes('.') ? `${PREFIX}${script.replaceAll('.', '__')}` : script,
  },
  runtime(given, decoys) {
    const traffic: Traffic[] = [];
    const options: AOptions = {
      ...given,
      sdkDirectory: SDK_DIRECTORY,
      onTraffic: (one) => {
        traffic.push(one);
      },
      // The decoys above the session: the directory of the run is made among them.
      ...(decoys === undefined ? {} : { runsDirectory: decoys.sessionDirectory }),
      // `opened.sh` shows what lies two levels above the run: a directory of its own.
      ...(decoys === undefined && launcher !== undefined ? { runsDirectory: ownDirectory() } : {}),
    };
    return {
      runtime: createRuntimeOf(
        options,
        partsOf(options, {
          flaws,
          ...(decoys && { launcher: PLANTING }),
          ...(launcher && { launcher }),
        }),
      ),
      observed: () => ({
        said: traffic,
        executedTools: ranByItself(traffic),
        connections: traffic.flatMap((one) =>
          'refused' in one ? [`refused: ${one.refused}`] : [],
        ),
      }),
    };
  },
});
