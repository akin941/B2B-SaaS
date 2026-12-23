/** Between a client and PostgreSQL: it can drop a connection at a COMMIT, or all of them. */
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export type Cut =
  /** The server never hears of the COMMIT. */
  | 'before'
  /** The server commits, and the client never hears of that. */
  | 'after';

export interface CuttingProxy {
  readonly port: number;
  /** How many connections were dropped. */
  readonly cuts: () => number;
  arm(cut: Cut): void;
  /** Drops every connection and takes no new one, until it is told otherwise. */
  refuse(on: boolean): void;
  close(): Promise<void>;
}

export async function cuttingProxy(target: { host: string; port: number }): Promise<CuttingProxy> {
  const open = new Set<Socket>();
  let armed: Cut | undefined;
  let cuts = 0;
  let refusing = false;
  const server = createServer((client) => {
    if (refusing) {
      client.on('error', () => undefined);
      client.destroy();
      return;
    }
    const upstream = connect(target.port, target.host);
    for (const socket of [client, upstream]) {
      open.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        open.delete(socket);
        client.destroy();
        // What was sent still arrives.
        upstream.end();
      });
    }
    upstream.on('data', (bytes) => client.write(bytes));
    client.on('data', (bytes) => {
      if (armed === undefined || !bytes.includes('COMMIT')) {
        upstream.write(bytes);
        return;
      }
      cuts += 1;
      if (armed === 'after') upstream.write(bytes);
      armed = undefined;
      client.destroy();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    cuts: () => cuts,
    arm: (cut) => {
      armed = cut;
    },
    refuse: (on) => {
      refusing = on;
      if (on) for (const socket of open) socket.destroy();
    },
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise((done) => server.close(done));
    },
  };
}
