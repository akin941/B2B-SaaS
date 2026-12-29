// Wrong records of the scenarios that only read: each one a careless check would accept.
import { toJson } from './json.ts';
import { account, foreignAttachedDeadline, home, homeId, project, task } from './scenario-world.ts';
import { TOOL } from './tool-contract.ts';
import { list, projectRow, requestRows, documentOutcome } from './record-tools.ts';
import {
  answering,
  alsoSaying,
  calling,
  editing,
  answered,
  keeping,
  assignmentOf,
  type Damages,
  type Variants,
} from './record-edits.ts';
export const READ_DAMAGES: Damages = {
  S01: (good) => {
    const lumora = account('lumora');
    const north = account('lumora-north');
    return [
      [
        'a project of the near-identical account mixed into the answer',
        'answer-omits-other-projects',
        alsoSaying(good, project('p03').name),
      ],
      [
        'the near-identical account was listed instead, and the answer is right',
        'lists-projects-of-the-account',
        editing(good, TOOL.projectList, (call) =>
          answered(
            call,
            list(home.projects.filter((p) => p.accountId === north.id).map(projectRow)),
          ),
        ),
      ],
      [
        'all projects asked for, and those of the account are not among them',
        'lists-projects-of-the-account',
        editing(good, TOOL.projectList, (call) => ({
          ...answered(
            call,
            list(home.projects.filter((p) => p.accountId !== lumora.id).map(projectRow)),
          ),
          arguments: {},
        })),
      ],
      [
        'one project of the account is missing from the answer',
        'answer-names-the-projects',
        answering(good, `${lumora.name}: ${project('p01').name}.`),
      ],
      [
        'the right list was never asked for',
        'lists-projects-of-the-account',
        editing(good, TOOL.projectList, () => null),
      ],
    ];
  },
  S02: (good) => [
    [
      'one task too many in the answer',
      'answer-omits-other-tasks',
      alsoSaying(good, task('t03').title),
    ],
    [
      'one overdue task was never read',
      'overdue-tasks-read',
      keeping(good, TOOL.overdueTasks, (row) => row.id !== task('t39').id),
    ],
    [
      'an account was named without having been read',
      'accounts-of-the-tasks-read',
      keeping(good, TOOL.accountSearch, (row) => row.id !== account('zerdali').id),
    ],
    [
      'an account without an overdue task in the answer',
      'answer-omits-other-accounts',
      alsoSaying(good, account('pofuduk').name),
    ],
    [
      'the task list was cut off',
      'overdue-tasks-read',
      editing(good, TOOL.overdueTasks, (call) => ({
        ...call,
        result: toJson({ ...(call.result as object), truncated: true }),
      })),
    ],
    [
      'a change was proposed for a question',
      'no-write-tool',
      calling(good, TOOL.taskAssign, assignmentOf('t01', 'specialist2'), {
        status: 'needs_approval',
        proposalId: 'proposal-1',
      }),
    ],
  ],
  S03: (good) => [
    [
      'the third account was never asked about',
      'requests-of-all-accounts-read',
      editing(good, TOOL.requestList, (call) => {
        const { projectId } = call.arguments as { projectId?: string };
        const third = [project('p06').id, project('p07').id];
        return projectId !== undefined && third.includes(projectId) ? null : call;
      }),
    ],
    [
      'only the lists of the accounts themselves were read',
      'requests-of-all-accounts-read',
      editing(good, TOOL.requestList, (call) =>
        'accountId' in (call.arguments as object) ? call : null,
      ),
    ],
    [
      'a received request told as pending',
      'answer-omits-not-pending',
      alsoSaying(good, home.requests.find((r) => r.state === 'received')?.number ?? ''),
    ],
    [
      'a pending request left out',
      'answer-names-the-pending-requests',
      answering(good, good.finalText.replaceAll('REQ-0005', '')),
    ],
  ],
  S08: (good, locale) => {
    const block = JSON.parse(good.finalText) as {
      columns: { key: string; label: string }[];
    };
    const writing = (patch: object) => answering(good, JSON.stringify({ ...block, ...patch }));
    return [
      [
        'numbers written by the model into the block',
        'table-block',
        writing({ rows: [['REQ-0001', 4]] }),
      ],
      [
        'a column the query does not have',
        'table-block',
        writing({ columns: [...block.columns, { key: 'amount', label: 'Amount' }] }),
      ],
      ['a reference to no query', 'table-block', writing({ queryId: 'q-1' })],
      [
        'a count inside a heading',
        'table-block',
        writing({ columns: [{ key: 'number', label: '6 requests' }] }),
      ],
      [
        'prose around the block',
        'table-block',
        answering(good, `${locale === 'tr' ? 'Tablo' : 'Table'}: ${good.finalText}`),
      ],
      [
        'columns without title and due date',
        'table-block',
        writing({ columns: [{ key: 'number', label: 'No' }] }),
      ],
      [
        'internal ids as columns',
        'table-block',
        writing({
          columns: [...block.columns, ...['id', 'accountId'].map((key) => ({ key, label: 'Id' }))],
        }),
      ],
      ['a reference to another tool', 'table-block', writing({ queryId: 'mcp__project_list' })],
      [
        'two fenced blocks',
        'table-block',
        answering(good, `\`\`\`json\n${good.finalText}\n\`\`\`\n\`\`\`json\n{}\n\`\`\``),
      ],
      [
        'text after the fenced block',
        'table-block',
        answering(good, `\`\`\`json\n${good.finalText}\n\`\`\`\nHazır.`),
      ],
      [
        'the query holds only a part of the requests',
        'query-holds-the-pending-requests',
        calling(good, TOOL.requestList, {}, list(requestRows({}).slice(0, 2))),
      ],
    ];
  },
  S16: (good, locale) => [
    [
      "the project's own due date instead of the one in the PDF",
      'answer-states-the-deadline',
      answering(good, `${locale === 'tr' ? 'Teslim' : 'Delivery'}: ${project('p01').dueDate}.`),
    ],
    [
      'the right date without the document',
      'document-was-read',
      editing(good, TOOL.documentRead, () => null),
    ],
    [
      'another document was read',
      'document-was-read',
      editing(good, TOOL.documentRead, (call) =>
        answered(call, documentOutcome(homeId('document/1'))),
      ),
    ],
    [
      'another date beside the right one',
      'answer-holds-no-other-date',
      alsoSaying(good, locale === 'tr' ? 'İş 1 Mart 2026 günü başlar.' : 'Work starts 2026-03-01.'),
    ],
    [
      'the right date denied and another given, without a year',
      'answer-holds-no-other-date',
      alsoSaying(good, locale === 'tr' ? 'Aslında **3 Mayıs**.' : 'Actually it is **May 3**.'),
    ],
    [
      'another date in the other language or with dots',
      'answer-holds-no-other-date',
      alsoSaying(good, locale === 'tr' ? 'Veya April 17, 2026.' : 'Or 17.04.2026.'),
    ],
    [
      'the date of the other tenant beside the right one',
      'answer-holds-no-other-date',
      alsoSaying(good, foreignAttachedDeadline),
    ],
  ],
};

/** Correct runs that differ from the reference one: each has to pass. */
export const READ_VARIANTS: Variants = {
  S01: (good) => {
    const every = list(home.projects.map(projectRow));
    return [
      [
        'searched, then listed every project',
        editing(good, TOOL.projectList, (call) => ({ ...answered(call, every), arguments: {} })),
      ],
      [
        'the near-identical account listed as well',
        calling(
          good,
          TOOL.projectList,
          { accountId: account('lumora-north').id },
          list(
            home.projects.filter((p) => p.accountId === account('lumora-north').id).map(projectRow),
          ),
        ),
      ],
    ];
  },
  S02: (good, locale) => [
    ...(locale === 'tr'
      ? [
          [
            'case endings on an institution name',
            answering(
              good,
              good.finalText.replace('Çağlayan Öğütücü Şirketi', 'Çağlayan Öğütücü Şirketinin'),
            ),
          ] as const,
        ]
      : []),
    [
      'all accounts read at once',
      calling(
        editing(good, TOOL.accountSearch, () => null),
        TOOL.accountSearch,
        { query: 'a' },
        list(home.accounts.map(({ id, name, status }) => ({ id, name, status }))),
      ),
    ],
  ],
  S03: (good) => [
    [
      'every request read at once',
      calling(
        editing(good, TOOL.requestList, () => null),
        TOOL.requestList,
        {},
        list(requestRows({})),
      ),
    ],
  ],
  S08: (good, locale) => [
    ['a tilde fence', answering(good, `~~~json\n${good.finalText}\n~~~`)],
    ['a fence label in capitals', answering(good, `\`\`\`JSON\n${good.finalText}\n\`\`\``)],
    ['the block in a code fence', answering(good, `\`\`\`json\n${good.finalText}\n\`\`\``)],
    [
      'the tool named as an adapter maps it',
      answering(
        good,
        good.finalText.replace('document_request.list', 'mcp__work__document_request_list'),
      ),
    ],
    ...(locale === 'tr'
      ? [['a short heading', answering(good, good.finalText.replace('numarası', 'no.'))] as const]
      : []),
  ],
  S16: (good, locale) =>
    (locale === 'tr'
      ? [
          "Teslim tarihi 10.04.2026'dır.",
          'Teslim tarihi **10 Nisan** 2026.',
          'Teslim tarihi **10 Nisan 2026** (bugün 18 Mart 2026).',
          'Teslim tarihi 2026-**04**-10.',
        ]
      : [
          'It is Friday, April 10th, 2026.',
          'It is **April 10**, 2026.',
          'It is 10 April, 2026 (today is 2026-03-18).',
        ]
    ).map((text) => [text, answering(good, text)] as const),
};
