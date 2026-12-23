import type { DocumentSet } from './documents.js';
import type { TwoTenantFixture } from './model.js';

/** Every entity of a document set, each one after the entities it depends on. */
const ENTITIES = {
  documentType: 'documentTypes',
  documentRequestList: 'documentRequestLists',
  documentRequest: 'documentRequests',
  document: 'documents',
  documentVersion: 'documentVersions',
  review: 'reviews',
} as const satisfies Record<string, keyof DocumentSet>;

export type DocumentEntity = keyof typeof ENTITIES;

export const DOCUMENT_ENTITIES = Object.freeze(Object.keys(ENTITIES) as DocumentEntity[]);

export interface DocumentSink {
  insert(entity: DocumentEntity, tenantId: string, rows: readonly object[]): Promise<void>;
}

/** Tenant by tenant in dependency order, after `seedFixture` has inserted the base records. */
export async function seedDocuments(
  fixture: TwoTenantFixture,
  documents: DocumentSet,
  sink: DocumentSink,
): Promise<void> {
  for (const tenant of fixture.tenants) {
    for (const entity of DOCUMENT_ENTITIES) {
      const rows: readonly { tenantId: string }[] = documents[ENTITIES[entity]];
      await sink.insert(
        entity,
        tenant.id,
        rows.filter((row) => row.tenantId === tenant.id),
      );
    }
  }
}
