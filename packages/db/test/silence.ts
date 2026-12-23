/** A proxy between a gate and the database, or its pooler, that stops answering when told to. */
import { connect, createServer, type Socket } from 'node:net';
import type { DbConfig } from '../src/bootstrap/index.ts';

/**
 * What the network does with the message the connection goes silent at: loses it, or delivers it
 * and loses the answer.
 */
export type Lost = 'request' | 'answer';
/** How a connection ends at that message instead: the client is told, one way or the other. */
export type Broken = 'reset' | 'closed';

/**
 * `config` leads through the proxy. A silent connection stays silent for good, on both sides: what
 * the gate sends is taken and goes nowhere, its closing too, so that the server never hears of it.
 * Later connections work.
 */
export async function silencing(target: DbConfig) {
  const silent = new Set<Socket>();
  const open: Socket[] = [];
  let trigger: { readonly text: string; readonly lost: Lost | Broken } | undefined;
  let closing = true;
  let dropped = Promise.withResolvers<undefined>();

  // Half open: the end of one side is passed on by hand, or kept.
  const proxy = createServer({ allowHalfOpen: true }, (client) => {
    const server = connect({ port: target.port, host: target.host, allowHalfOpen: true });
    open.push(client, server);
    client.on('data', (data) => {
      if (silent.has(client)) return;
      if (trigger && data.includes(trigger.text)) {
        const { lost } = trigger;
        trigger = undefined;
        if (lost === 'reset' || lost === 'closed') {
          if (lost === 'reset') client.resetAndDestroy();
          else client.end();
          server.destroy();
          return;
        }
        silent.add(client);
        if (lost === 'request') return;
      }
      server.write(data);
    });
    server.on('data', (data) => silent.has(client) || client.write(data));
    const gone = () => {
      if (silent.has(client)) dropped.resolve(undefined);
      else if (closing) server.destroy();
    };
    for (const event of ['end', 'close', 'error']) client.on(event, gone);
    for (const event of ['end', 'close', 'error']) {
      server.on(event, () => {
        if (closing && !silent.has(client)) client.destroy();
      });
    }
  });
  await new Promise<void>((listening) => proxy.listen(0, '127.0.0.1', listening));
  const { port } = proxy.address() as { port: number };
  return {
    config: { ...target, host: '127.0.0.1', port },
    /** The connections that are open now. */
    silence: () => {
      dropped = Promise.withResolvers();
      for (const socket of open) silent.add(socket);
    },
    /** The next connection that sends `text`, from that message on. */
    silenceAt: (text: string, lost: Lost) => {
      dropped = Promise.withResolvers();
      trigger = { text, lost };
    },
    /** The next connection that sends `text` ends there, and the message is lost. */
    breakAt: (text: string, how: Broken) => {
      trigger = { text, lost: how };
    },
    /** Every connection goes on working, and its closing is never answered. */
    ignoreClosing: () => {
      closing = false;
    },
    /** Resolves when the gate has closed a connection that the last call silenced. */
    dropped: () => dropped.promise,
    close: () => {
      for (const socket of open) socket.destroy();
      proxy.close();
    },
  };
}
