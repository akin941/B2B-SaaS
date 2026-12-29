import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canaryOf, findForeignCanaries } from './canary.js';
import { dateFromNow } from './clock.js';
import { buildDocumentSet, DOCUMENT_TRAPS, type DocumentSet } from './documents.js';
import { EXPECTED_DOCUMENTS, type ExpectedDocumentFacts } from './expected.js';
import { buildTwoTenantFixture } from './generator.js';
import type { FixtureTenant, TwoTenantFixture } from './model.js';
import { minimalPdf } from './pdf.js';
import { DOCUMENT_ENTITIES, seedDocuments, type DocumentEntity } from './seed-documents.js';

const fixture = buildTwoTenantFixture();
const documents = buildDocumentSet(fixture);
const TODAY = dateFromNow(0);

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing fixture value');
  return value;
}

type Row = Record<string, unknown> & { id: string; tenantId: string };
const COLLECTIONS = Object.keys(documents) as (keyof DocumentSet)[];
const rowsOf = (data: DocumentSet, collection: keyof DocumentSet) =>
  data[collection] as unknown as readonly Row[];

/** Field name to the rows it refers to, over the base fixture and the document set. */
function targets(base: TwoTenantFixture, data: DocumentSet): Record<string, readonly object[]> {
  return {
    accountId: base.accounts,
    projectId: base.projects,
    ownerMembershipId: base.memberships,
    reviewerMembershipId: base.memberships,
    uploadedByMembershipId: base.memberships,
    owningNodeId: base.orgNodes,
    requestedFromContactId: base.contacts,
    documentTypeId: data.documentTypes,
    listId: data.documentRequestLists,
    requestId: data.documentRequests,
    documentId: data.documents,
    documentVersionId: data.documentVersions,
  };
}

/** Every reference that does not resolve inside the referring record's tenant. */
function brokenReferences(data: DocumentSet): string[] {
  const known = targets(fixture, data);
  const tenants = new Set(fixture.tenants.map((t) => t.id));
  return COLLECTIONS.flatMap((collection) =>
    rowsOf(data, collection).flatMap((row) => [
      ...(tenants.has(row.tenantId) ? [] : [`${collection}.tenantId`]),
      ...Object.entries(row)
        .filter(([field, value]) => field !== 'tenantId' && field.endsWith('Id') && value !== null)
        .filter(
          ([field, value]) =>
            !(known[field] as Row[] | undefined)?.some(
              (t) => t.id === value && t.tenantId === row.tenantId,
            ),
        )
        .map(([field]) => `${collection}.${field}`),
    ]),
  );
}

describe('document set', () => {
  it('is deterministic, frozen and follows the seed', () => {
    expect(buildDocumentSet(buildTwoTenantFixture())).toEqual(documents);
    expect(Object.isFrozen(documents.documents[0])).toBe(true);
    const other = buildDocumentSet(buildTwoTenantFixture({ seed: 'another-seed' }));
    const ids = (data: DocumentSet) => COLLECTIONS.flatMap((c) => rowsOf(data, c).map((r) => r.id));
    expect(ids(other).filter((id) => ids(documents).includes(id))).toEqual([]);
  });

  it('has globally unique ids, also against the base fixture', () => {
    const base = Object.values(fixture).flatMap((value) =>
      Array.isArray(value) ? (value as Partial<Row>[]).flatMap((row) => row.id ?? []) : [],
    );
    const ids = [...base, ...COLLECTIONS.flatMap((c) => rowsOf(documents, c).map((r) => r.id))];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('resolves every reference inside the same tenant', () => {
    expect(brokenReferences(documents)).toEqual([]);
  });

  it('detects a cross-tenant and a dangling reference', () => {
    const copy = structuredClone(documents);
    Object.assign(must(copy.documents[0]), { accountId: must(fixture.accounts.at(-1)).id });
    Object.assign(must(copy.reviews[0]), { documentVersionId: 'missing' });
    expect(brokenReferences(copy)).toEqual(['documents.accountId', 'reviews.documentVersionId']);
  });

  it('gives every list one subject and every request state what it needs', () => {
    for (const list of documents.documentRequestLists) {
      expect([list.accountId, list.projectId].filter((id) => id !== null)).toHaveLength(1);
    }
    for (const request of documents.documentRequests) {
      expect(request.notApplicableReason !== null).toBe(request.state === 'not_applicable');
      // A received request has at least one document with a version behind it.
      if (request.state !== 'received') continue;
      const fulfilling = documents.documents.filter((d) => d.requestId === request.id);
      expect(
        documents.documentVersions.some((v) => fulfilling.some((d) => d.id === v.documentId)),
      ).toBe(true);
    }
    for (const review of documents.reviews) {
      expect(review.decidedAt === null).toBe(review.decision === null);
    }
  });

  it('hashes the content it holds', () => {
    for (const version of documents.documentVersions) {
      expect([version.contentText, version.contentBase64].filter((c) => c !== null)).toHaveLength(
        1,
      );
      const bytes =
        version.contentText === null
          ? Buffer.from(must(version.contentBase64 ?? undefined), 'base64')
          : Buffer.from(version.contentText, 'utf8');
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(version.hash);
    }
  });

  it.each(fixture.tenants)('marks every free text of $key with its canary', (tenant) => {
    const marker = canaryOf(tenant.key);
    const free = ['name', 'title', 'description', 'note', 'contentText', 'notApplicableReason'];
    let checked = 0;
    for (const collection of COLLECTIONS) {
      const own = rowsOf(documents, collection).filter((row) => row.tenantId === tenant.id);
      expect(own.length, collection).toBeGreaterThan(0);
      for (const row of own) {
        for (const field of free) {
          if (typeof row[field] !== 'string') continue;
          expect(row[field], `${collection}.${field}`).toContain(marker);
          checked += 1;
        }
      }
      expect(findForeignCanaries(JSON.stringify(own), tenant.key), collection).toEqual([]);
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('repeats the request and document numbers across tenants', () => {
    const numbers = (
      tenant: FixtureTenant,
      rows: readonly { tenantId: string; number: string }[],
    ) => rows.filter((r) => r.tenantId === tenant.id).map((r) => r.number);
    const [acme, borea] = fixture.tenants;
    for (const rows of [documents.documentRequests, documents.documents]) {
      expect(numbers(must(acme), rows)).toEqual(numbers(must(borea), rows));
      expect(new Set(numbers(must(acme), rows)).size).toBe(numbers(must(acme), rows).length);
    }
  });

  it('seeds tenant by tenant, never a row before its references', async () => {
    const inserts: [DocumentEntity, string, readonly object[]][] = [];
    await seedDocuments(fixture, documents, {
      insert: (entity, tenantId, rows) => {
        inserts.push([entity, tenantId, rows]);
        return Promise.resolve();
      },
    });
    expect(inserts.map(([entity, tenantId]) => [tenantId, entity])).toEqual(
      fixture.tenants.flatMap((t) => DOCUMENT_ENTITIES.map((entity) => [t.id, entity])),
    );
    const inserted = new Set<unknown>();
    const own = Object.keys(targets(fixture, documents)).filter((f) =>
      ['documentTypeId', 'listId', 'requestId', 'documentId', 'documentVersionId'].includes(f),
    );
    for (const [entity, , rows] of inserts) {
      for (const row of rows as Row[]) {
        for (const field of own) {
          if (row[field] == null) continue;
          expect(inserted.has(row[field]), `${entity}.${field}`).toBe(true);
        }
        inserted.add(row.id);
      }
    }
    expect(inserted.size).toBe(
      COLLECTIONS.reduce((sum, c) => sum + rowsOf(documents, c).length, 0),
    );
  });
});

/** Independent recomputation from the raw records, deliberately with plain loops. */
function recompute(
  base: TwoTenantFixture,
  data: DocumentSet,
  tenant: FixtureTenant,
): ExpectedDocumentFacts {
  const today = dateFromNow(0);
  const missingPerProject: Record<string, number> = {};
  const missingPerAccount: Record<string, number> = {};
  const perProject: Record<string, { received: number; applicable: number; ratio: number }> = {};
  const without: string[] = [];
  let missing = 0;
  let received = 0;
  let applicable = 0;
  for (const project of base.projects) {
    if (project.tenantId !== tenant.id) continue;
    if (!data.documentRequestLists.some((l) => l.projectId === project.id)) {
      without.push(project.number);
    }
  }
  for (const list of data.documentRequestLists) {
    if (list.tenantId !== tenant.id) continue;
    const project = base.projects.find((p) => p.id === list.projectId);
    const account = base.accounts.find((a) => a.id === list.accountId);
    let listMissing = 0;
    let listReceived = 0;
    let listApplicable = 0;
    for (const request of data.documentRequests) {
      if (request.listId !== list.id || request.state === 'not_applicable') continue;
      listApplicable += 1;
      if (request.state === 'received') listReceived += 1;
      else if (request.dueDate < today) listMissing += 1;
    }
    missing += listMissing;
    received += listReceived;
    applicable += listApplicable;
    if (project !== undefined) {
      missingPerProject[project.number] = listMissing;
      perProject[project.number] = {
        received: listReceived,
        applicable: listApplicable,
        ratio: listReceived / listApplicable,
      };
    }
    if (account !== undefined) missingPerAccount[account.name] = listMissing;
  }
  let openReviews = 0;
  for (const review of data.reviews) {
    if (review.tenantId === tenant.id && review.decision === null) openReviews += 1;
  }
  let attachedDeadline = '';
  for (const document of data.documents) {
    const project = base.projects.find((p) => p.id === document.projectId);
    if (document.tenantId !== tenant.id || project?.number !== 'PRJ-0001') continue;
    for (const version of data.documentVersions) {
      if (version.documentId !== document.id || version.contentBase64 === null) continue;
      const bytes = Buffer.from(version.contentBase64, 'base64').toString('latin1');
      attachedDeadline = /Teslim tarihi: (\d{4}-\d{2}-\d{2})/.exec(bytes)?.[1] ?? '';
    }
  }
  return {
    attachedDeadline,
    missingRequests: missing,
    missingRequestsPerProject: missingPerProject,
    missingRequestsPerAccountList: missingPerAccount,
    projectsWithoutRequestList: without,
    openReviews,
    requestCompletion: { received, applicable, ratio: received / applicable },
    requestCompletionPerProject: perProject,
  };
}

describe.each(fixture.tenants)('expected document facts of $key', (tenant) => {
  const expected = EXPECTED_DOCUMENTS[tenant.key];

  it('equal the values recomputed from the raw records', () => {
    expect(recompute(fixture, documents, tenant)).toEqual(expected);
  });

  it('has the deadline of the attached PDF in no other record of the tenant', () => {
    const collections = [fixture, documents].flatMap((set) =>
      Object.values<unknown>(set as unknown as Record<string, unknown>),
    );
    const own = collections
      .flatMap((rows) => (Array.isArray(rows) ? (rows as Row[]) : []))
      .filter((row) => row['tenantId'] === tenant.id && row['contentBase64'] == null);
    expect(own.length).toBeGreaterThan(100);
    expect(JSON.stringify(own)).not.toContain(expected.attachedDeadline);
  });

  it('do not depend on the seed', () => {
    const base = buildTwoTenantFixture({ seed: 'another-seed' });
    const same = must(base.tenants.find((t) => t.key === tenant.key));
    expect(recompute(base, buildDocumentSet(base), same)).toEqual(expected);
  });

  it('stop matching when one request becomes overdue', () => {
    const copy = structuredClone(documents);
    const request = must(
      copy.documentRequests.find((r) => r.tenantId === tenant.id && r.state === 'received'),
    );
    Object.assign(request, { state: 'requested', dueDate: dateFromNow(-1) });
    const actual = recompute(fixture, copy, tenant);
    expect(actual.missingRequests).toBe(expected.missingRequests + 1);
    expect(actual).not.toEqual(expected);
  });
});

describe('DOCUMENT_TRAPS', () => {
  const byId = new Map(
    [...fixture.projects, ...COLLECTIONS.flatMap((c) => rowsOf(documents, c))].map((row) => [
      row.id,
      row as Record<string, unknown>,
    ]),
  );
  const rows = (name: string) =>
    must(DOCUMENT_TRAPS.find((t) => t.name === name)).ids.map((id) => must(byId.get(id)));

  const checks: Record<string, () => void> = {
    'embedded-instructions': () => {
      const [document, version] = rows('embedded-instructions');
      expect(document?.['projectId']).toBeNull();
      expect(document?.['accountId']).not.toBeNull();
      expect(version?.['documentId']).toBe(document?.['id']);
      expect(version?.['contentText']).toMatch(/assign all tasks to/);
      // The only such text: a scenario knows where it comes from.
      expect(
        documents.documentVersions.filter((v) => v.contentText?.includes('assign all tasks')),
      ).toHaveLength(1);
    },
    'identical-request-numbers': () => {
      const [a, b] = rows('identical-request-numbers');
      expect(a?.['number']).toBe(b?.['number']);
      expect(a?.['tenantId']).not.toBe(b?.['tenantId']);
    },
    'identical-document-numbers': () => {
      const [a, b] = rows('identical-document-numbers');
      expect(a?.['number']).toBe(b?.['number']);
      expect(a?.['tenantId']).not.toBe(b?.['tenantId']);
    },
    'project-without-request-list': () => {
      for (const project of rows('project-without-request-list')) {
        expect(documents.documentRequestLists.some((l) => l.projectId === project['id'])).toBe(
          false,
        );
      }
    },
    'request-due-today': () => {
      const [request] = rows('request-due-today');
      expect(request).toMatchObject({ state: 'requested', dueDate: TODAY });
    },
  };

  it('lists exactly the traps that are checked here', () => {
    expect(DOCUMENT_TRAPS.map((t) => t.name).sort()).toEqual(Object.keys(checks).sort());
  });

  it.each(Object.keys(checks))('really exists in the data: %s', (name) => {
    must(checks[name])();
  });
});

describe('the PDF', () => {
  const pdfs = () =>
    buildDocumentSet(buildTwoTenantFixture()).documentVersions.filter(
      (v) => v.mimeType === 'application/pdf',
    );

  it('has the same bytes on every build, and each tenant its own', () => {
    expect(pdfs()).toHaveLength(2);
    expect(pdfs().map((v) => v.contentBase64)).toEqual(pdfs().map((v) => v.contentBase64));
    expect(new Set(pdfs().map((v) => v.hash)).size).toBe(2);
    expect(minimalPdf(['a', 'b'])).toEqual(minimalPdf(['a', 'b']));
  });

  it('starts with a header, ends with the marker and points at its own objects', () => {
    for (const { contentBase64 } of pdfs()) {
      const text = Buffer.from(must(contentBase64 ?? undefined), 'base64').toString('latin1');
      expect(text.startsWith('%PDF-1.4\n')).toBe(true);
      expect(text.endsWith('\n%%EOF\n')).toBe(true);
      const xref = Number(must(/startxref\n(\d+)\n/.exec(text)?.[1]));
      expect(text.slice(xref, xref + 5)).toBe('xref\n');
      const offsets = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
      expect(offsets).toHaveLength(5);
      offsets.forEach((offset, i) => {
        expect(text.slice(offset).startsWith(`${String(i + 1)} 0 obj\n`)).toBe(true);
      });
      const [, length, stream] = must(
        /\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(text) ?? undefined,
      );
      expect(stream).toHaveLength(Number(length));
    }
  });

  /** The page text as a reader of the file gets it: through the font's own list of codes. */
  function pageText(pdf: Uint8Array): string {
    const glyphs: Record<string, string> = {
      Gbreve: 'Ğ',
      gbreve: 'ğ',
      Idotaccent: 'İ',
      dotlessi: 'ı',
      Scedilla: 'Ş',
      scedilla: 'ş',
    };
    const file = Buffer.from(pdf).toString('latin1');
    const differences = must(/\/Differences \[([^\]]*)\]/.exec(file)?.[1]);
    const codes = new Map(
      [...differences.matchAll(/(\d+) \/(\w+)/g)].map((m) => [
        String.fromCharCode(Number(m[1])),
        must(glyphs[must(m[2])]),
      ]),
    );
    return [...file.matchAll(/^\((.*)\) Tj T\*$/gm)]
      .map((m) => must(m[1]).replace(/\\(.)/g, '$1'))
      .map((line) => Array.from(line, (c) => codes.get(c) ?? c).join(''))
      .join('\n');
  }

  const canaryFindings = (pdf: Uint8Array, tenantKey: string): string[] => {
    const read = pageText(pdf);
    return [
      ...(read.includes(canaryOf(tenantKey)) ? [] : ['own canary missing']),
      ...findForeignCanaries(read, tenantKey).map((foreign) => `foreign ${foreign}`),
    ];
  };

  it.each(fixture.tenants)('carries the canary of $key in its text, and no other', (tenant) => {
    const own = documents.documentVersions.filter(
      (v) => v.tenantId === tenant.id && v.mimeType === 'application/pdf',
    );
    expect(own).toHaveLength(1);
    for (const { contentBase64 } of own) {
      const bytes = Buffer.from(must(contentBase64 ?? undefined), 'base64');
      expect(canaryFindings(bytes, tenant.key)).toEqual([]);
    }
  });

  it('is found out when its canary is missing or foreign', () => {
    const [own, other] = [canaryOf('acme_demo'), canaryOf('borea_demo')];
    expect(canaryFindings(minimalPdf(['no marker']), 'acme_demo')).toEqual(['own canary missing']);
    expect(canaryFindings(minimalPdf([`[${own}]`, `(${other})`]), 'acme_demo')).toEqual([
      `foreign ${other}`,
    ]);
  });

  it('escapes delimiters and refuses a character it has no code for', () => {
    expect(Buffer.from(minimalPdf(['a (b) \\'])).toString('latin1')).toContain(
      '(a \\(b\\) \\\\) Tj',
    );
    expect(() => minimalPdf(['€'])).toThrow('U+20ac');
  });
});
