import { fixtureId } from './ids.js';

export interface Trap {
  readonly name: string;
  readonly description: string;
  readonly ids: readonly string[];
}

const BOTH = ['acme_demo', 'borea_demo'] as const;
const inBoth = (...paths: string[]): string[] =>
  BOTH.flatMap((tenant) => paths.map((path) => `${tenant}/${path}`));

const TRAP_PATHS: readonly (readonly [name: string, description: string, paths: string[]])[] = [
  [
    'near-identical-account-names',
    'Both tenants have an account whose names differ only in a diacritic.',
    inBoth('account/lumora', 'account/lumora-north'),
  ],
  [
    'near-identical-contact-names',
    'Both tenants have contacts whose names differ only in a diacritic or a dot.',
    inBoth('contact/deniz', 'contact/ilgin', 'contact/ipek'),
  ],
  [
    'identical-project-numbers',
    'Project numbers repeat across tenants.',
    inBoth(...Array.from({ length: 10 }, (_, i) => `project/p${String(i + 1).padStart(2, '0')}`)),
  ],
  [
    'turkish-i-variants',
    'Account names of one tenant differ only in I, ı and i: naive case folding merges them.',
    inBoth('account/kivilcim-upper', 'account/kivilcim-plain', 'account/kivilcim-dotless'),
  ],
  ['turkish-diacritics', 'Names with ş, ğ, ü, ö and ç.', inBoth('account/caglayan')],
  [
    'mixed-language-text',
    'Free text that mixes Turkish and English.',
    inBoth('task/t01', 'project/p01'),
  ],
  [
    'closed-project-with-overdue-tasks',
    'A closed project that still has open overdue tasks (project first, then the tasks).',
    ['acme_demo/project/p05', 'acme_demo/task/t18', 'acme_demo/task/t19'].concat(
      'borea_demo/project/p05',
      'borea_demo/task/t16',
      'borea_demo/task/t18',
    ),
  ],
  [
    'task-due-today',
    "A task due on FIXTURE_NOW's date: it is not overdue.",
    ['acme_demo/task/t03', 'borea_demo/task/t02'],
  ],
];

export function trapsFor(seed: string): Trap[] {
  return TRAP_PATHS.map(([name, description, paths]) => ({
    name,
    description,
    ids: paths.map((path) => fixtureId(seed, path)),
  }));
}
