/**
 * Would the previous version of the application still work on the new schema? Objects are matched
 * by their catalog identity where a rename or a drop-and-recreate must show, so both snapshots
 * must come from the same database.
 */
import type { Column, Relation, Restriction, Snapshot } from './snapshot.ts';

const KINDS: Record<string, string> = {
  r: 'table',
  p: 'table',
  f: 'foreign table',
  v: 'view',
  m: 'materialized view',
  S: 'sequence',
  c: 'composite type',
};
const kindOf = (relation: Relation) => KINDS[relation.kind] ?? 'relation';
/** Tables hold data: a new one under an old name is not the old one. */
const isTable = (relation: Relation) => ['r', 'p', 'f'].includes(relation.kind);

const RESTRICTIONS: Record<string, string> = {
  c: 'CHECK constraint',
  u: 'UNIQUE constraint',
  p: 'primary key',
  f: 'foreign key',
  x: 'exclusion constraint',
  i: 'unique index',
};

export function incompatibilities(base: Snapshot, head: Snapshot): string[] {
  const found = new Set<string>();
  const headByOid = new Map([...head.relations.values()].map((r) => [r.oid, r]));

  /** The relation of the new schema that the old application would be talking to. */
  const successors = new Map<Relation, Relation>();
  for (const old of base.relations.values()) {
    const now = isTable(old) ? headByOid.get(old.oid) : head.relations.get(old.key);
    if (now?.key !== old.key) {
      found.add(`dropped or renamed ${kindOf(old)} ${old.key}`);
    } else if (now.kind !== old.kind) {
      found.add(`${old.key} changed from a ${kindOf(old)} to a ${kindOf(now)}`);
    } else {
      successors.set(old, now);
    }
  }
  const existing = new Set(successors.values());

  const survivingColumns = new Set<Column>();
  for (const old of base.columns) {
    const relation = successors.get(old.relation);
    if (!relation) continue;
    const now = head.columns.find(
      (c) =>
        c.relation === relation &&
        (isTable(relation) ? c.number === old.number : c.key === old.key),
    );
    if (now?.key !== old.key) {
      found.add(`dropped or renamed column ${old.key}`);
      if (now) survivingColumns.add(now);
      continue;
    }
    survivingColumns.add(now);
    if (now.type !== old.type) {
      found.add(`changed type of column ${old.key}: ${old.type} to ${now.type}`);
    }
    if (!old.notNull && now.notNull) found.add(`column ${old.key} became NOT NULL`);
    if (old.notNull && old.hasDefault && now.notNull && !now.hasDefault) {
      found.add(`NOT NULL column ${old.key} lost its default`);
    }
  }
  for (const column of head.columns) {
    if (!existing.has(column.relation) || !isTable(column.relation)) continue;
    if (!survivingColumns.has(column) && column.notNull && !column.hasDefault) {
      found.add(`new NOT NULL column without a default: ${column.key}`);
    }
  }

  const plain = (r: Restriction) => r.definition.replace(/ NOT VALID$/, '');
  for (const now of head.restrictions) {
    if (!existing.has(now.relation)) continue;
    const unchanged = base.restrictions.some(
      (old) =>
        old.relation.oid === now.relation.oid && old.name === now.name && plain(old) === plain(now),
    );
    if (unchanged) continue;
    const columns = head.columns.filter(
      (c) => c.relation === now.relation && now.columns.includes(c.number),
    );
    // Harmless only if every column is new, stays NULL when the old application inserts, and the
    // rule accepts those NULLs.
    const harmless =
      columns.length > 0 &&
      columns.length === now.columns.length &&
      columns.every(
        (c) => !survivingColumns.has(c) && !c.notNull && !c.hasDefault && !c.generated,
      ) &&
      now.nullSafe;
    if (!harmless) {
      found.add(`new ${String(RESTRICTIONS[now.type])} ${now.name} on ${now.relation.key}`);
    }
  }
  // ON CONFLICT in the old application needs its unique rule.
  for (const old of base.restrictions) {
    const relation = successors.get(old.relation);
    if (!relation || !'upxi'.includes(old.type)) continue;
    if (!head.restrictions.some((r) => r.relation === relation && r.name === old.name)) {
      found.add(`dropped ${String(RESTRICTIONS[old.type])} ${old.name} on ${old.relation.key}`);
    }
  }

  for (const [signature, result] of base.functions) {
    const now = head.functions.get(signature);
    if (now === undefined) found.add(`dropped or renamed function ${signature}`);
    else if (now !== result) found.add(`changed result type of function ${signature}`);
  }

  for (const [name, old] of base.types) {
    const now = head.types.get(name);
    if (!now) {
      found.add(`dropped or renamed type ${name}`);
    } else if (old.kind === 'enum') {
      for (const label of old.members) {
        if (!now.members.includes(label)) found.add(`removed value '${label}' of enum ${name}`);
      }
    } else if (
      now.members.some((c) => !old.members.includes(c)) &&
      base.columns.some((c) => c.dataType === name || c.dataType === `${name}[]`)
    ) {
      found.add(`new constraint on domain ${name}, which existing columns use`);
    }
  }

  // Row-level security: switching it on, or narrowing it, hides rows or refuses writes.
  for (const [old, now] of successors) {
    if (!old.rls && now.rls) found.add(`row-level security switched on for ${now.key}`);
    if (!old.forceRls && now.forceRls) found.add(`row-level security forced on ${now.key}`);
    const before = base.policies.filter((p) => p.relation === old);
    const after = head.policies.filter((p) => p.relation === now);
    for (const policy of before) {
      const same = after.find((p) => p.name === policy.name);
      if (same?.definition !== policy.definition || same.permissive !== policy.permissive) {
        found.add(`dropped or changed policy ${policy.name} on ${now.key}`);
      }
    }
    for (const policy of after) {
      if (!policy.permissive && !before.some((p) => p.name === policy.name)) {
        found.add(`new restrictive policy ${policy.name} on ${now.key}`);
      }
    }
  }

  // A privilege on an object that is gone is reported as the dropped object.
  for (const [privilege, object] of base.privileges) {
    const stillThere =
      head.entries.has(object) ||
      ['relation', 'column', 'function', 'type'].some((k) => head.entries.has(`${k} ${object}`));
    if (stillThere && !head.privileges.has(privilege)) {
      found.add(`privilege revoked: ${privilege}`);
    }
  }

  const blockedBefore = new Set(base.blockedCalls.map((c) => c.text));
  for (const call of head.blockedCalls) {
    if (existing.has(call.relation) && !blockedBefore.has(call.text)) found.add(call.text);
  }
  return [...found].sort();
}

/** Objects that differ between two ways of building what should be the same schema. */
export function differences(one: Snapshot, other: Snapshot): string[] {
  const keys = new Set([...one.entries.keys(), ...other.entries.keys()]);
  return [...keys].filter((key) => one.entries.get(key) !== other.entries.get(key)).sort();
}

/**
 * Views carry the default privileges of tables but cannot have row-level security, so one in the
 * application schema must run as its caller and be listed. A materialized view never can.
 */
export function forbiddenViews(snapshot: Snapshot, listed: readonly string[]): string[] {
  return [...snapshot.relations.values()]
    .filter((r) => r.key.startsWith('app.') && (r.kind === 'v' || r.kind === 'm'))
    .filter((r) => r.kind === 'm' || !r.securityInvoker || !listed.includes(r.key))
    .map((r) =>
      r.kind === 'm'
        ? `materialized view ${r.key} is not allowed in schema app`
        : `view ${r.key} is not allowed: it needs security_invoker = true and an entry in allowed-views.txt`,
    )
    .sort();
}
