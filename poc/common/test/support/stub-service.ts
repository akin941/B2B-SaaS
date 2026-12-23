// An external service that answers as a test scripts it: with any status, with the effect or
// without, at once or when the test lets it. The paths are those of `startFakeExternalService`.
import { createGate, type Gate } from '@aibos/testing';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Answer {
  /** Whether the reminder is sent, whatever the answer says. */
  readonly effect: boolean;
  /** `lose`: the connection drops without an answer. */
  readonly status: number | 'lose';
  /** The request is worked on only once this opens. */
  readonly hold?: Gate;
}

export const OK: Answer = { effect: true, status: 200 };

export interface StubService {
  readonly url: string;
  /** For the next requests, in order; after them every request is answered `OK`. */
  script(...answers: Answer[]): void;
  /** From now on a look-up gets no answer at all. */
  muteLookups(): void;
  /** Requests that have arrived, answered or not. */
  requests(): number;
  effects(): number;
  close(): Promise<void>;
}

export const held = (answer: Omit<Answer, 'hold'>) => {
  const gate = createGate();
  return { gate, answer: { ...answer, hold: gate } };
};

async function body(request: IncomingMessage): Promise<{ reference?: string }> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length === 0 ? {} : (JSON.parse(Buffer.concat(chunks).toString('utf8')) as object);
}

export async function startStubService(): Promise<StubService> {
  const answers: Answer[] = [];
  const references: (string | undefined)[] = [];
  let requests = 0;
  let mute = false;
  const server = createServer((request, response) => {
    void (async () => {
      const lookup = /^\/queryable\/reminders\/([^/]+)$/.exec(request.url ?? '')?.[1];
      if (request.method === 'GET' && lookup !== undefined) {
        if (mute) return;
        const found = references.filter((reference) => reference === lookup);
        response.writeHead(found.length > 0 ? 200 : 404, { connection: 'close' });
        response.end(JSON.stringify({ effects: found.map(() => ({ sequence: 1 })) }));
        return;
      }
      const { reference } = await body(request);
      const answer = answers.shift() ?? OK;
      requests += 1;
      await answer.hold?.wait();
      if (answer.effect) references.push(reference);
      if (answer.status === 'lose') {
        response.destroy();
        return;
      }
      response.writeHead(answer.status, { connection: 'close' });
      response.end(JSON.stringify({ id: `reminder_${String(references.length)}`, status: 'sent' }));
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    script: (...next) => answers.push(...next),
    muteLookups: () => {
      mute = true;
    },
    requests: () => requests,
    effects: () => references.length,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
