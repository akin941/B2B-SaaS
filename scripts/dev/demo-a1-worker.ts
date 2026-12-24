/** The worker process of `pnpm demo:a1`: the worker of the server with the demo's one consumer. */
import { runWorker } from '../../apps/server/src/worker.ts';
import { effect } from './demo-a1-parts.ts';

const worker = await runWorker(process.env, [effect]);
process.once('SIGTERM', () => {
  void worker.close();
});
process.stdout.write('ready\n');
