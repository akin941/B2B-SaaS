// What the killed test system and the test that kills it share: what a process of it is told, and
// its proposal store in one file. The file is written beside and renamed over, so that a process
// killed while writing leaves the old content or the new, never a part.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Locale } from './facts.ts';
import type { ExternalEndpoint } from './fake-external-service.ts';
import type { Flaws, Proposal, ProposalStore } from './in-test-system.ts';
import type { S12Moment } from './runtime-scenarios.ts';

export interface WorkerInput {
  readonly mode: 'run' | 'resume';
  readonly endpoint: ExternalEndpoint;
  readonly moment: S12Moment;
  readonly locale: Locale;
  readonly storePath: string;
  readonly runId: string;
  readonly clock: string;
  readonly modelBaseUrl: string;
  readonly externalServiceUrl: string;
  /** `forgetsTheRun`: the second process does not see that the run had ended. */
  readonly flaws: Flaws & { readonly forgetsTheRun?: boolean };
}

interface Content {
  finished: boolean;
  proposals: Proposal[];
}

export function fileStore(path: string): ProposalStore {
  const read = (): Content => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Content;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { finished: false, proposals: [] };
    }
  };
  const write = (content: Content) => {
    writeFileSync(`${path}.tmp`, JSON.stringify(content));
    renameSync(`${path}.tmp`, path);
  };
  return {
    finished: () => read().finished,
    finish: () => {
      write({ ...read(), finished: true });
    },
    all: () => read().proposals,
    put: (proposal) => {
      const content = read();
      const others = content.proposals.filter((p) => p.id !== proposal.id);
      write({ ...content, proposals: [...others, proposal] });
    },
  };
}
