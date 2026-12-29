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

export interface Finding {
  /** What an annotation must name to accept it: the kind, then the name (`column app.t.c`). */
  object: string;
  text: string;
  /**
   * The annotation that can accept it: `contract` for a removal or a new restriction,
   * `isolation` for a change to what tenants can see, `never` for switching isolation off.
   */
  rule: 'contract' | 'isolation' | 'never';
}

/** The object of a privilege, named as annotations name it. */
function kinded(snapshot: Snapshot, object: string): string {
  if (object.startsWith('schema ')) return object;
  const relation = snapshot.relations.get(object);
  if (relation) return `${kindOf(relation)} ${object}`;
  if (snapshot.columns.some((c) => c.key === object)) return `column ${object}`;
  return `${snapshot.functions.has(object) ? 'function' : 'type'} ${object}`;
}

export function incompatibilities(base: Snapshot, head: Snapshot): Finding[] {
  const found = new Map<string, Finding>();
  const add = (object: string, text: string, rule: Finding['rule'] = 'contract') => {
    found.set(text, { object, text, rule });
  };
  const headByOid = new Map([...head.relations.values()].map((r) => [r.oid, r]));

  /** The relation of the new schema that the old application would be talking to. */
  const successors = new Map<Relation, Relation>();
  for (const old of base.relations.values()) {
    const now = isTable(old) ? headByOid.get(old.oid) : head.relations.get(old.key);
    if (now?.key !== old.key) {
      add(`${kindOf(old)} ${old.key}`, `dropped or renamed ${kindOf(old)} ${old.key}`);
    } else if (now.kind !== old.kind) {
      add(
        `${kindOf(old)} ${old.key}`,
        `${old.key} changed from a ${kindOf(old)} to a ${kindOf(now)}`,
      );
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
      add(`column ${old.key}`, `dropped or renamed column ${old.key}`);
      if (now) survivingColumns.add(now);
      continue;
    }
    survivingColumns.add(now);
    if (now.type !== old.type) {
      add(`column ${old.key}`, `changed type of column ${old.key}: ${old.type} to ${now.type}`);
    }
    if (!old.notNull && now.notNull) add(`column ${old.key}`, `column ${old.key} became NOT NULL`);
    // Nullable too: the old application's inserts would start writing NULL.
    if (old.hasDefault && !now.hasDefault)
      add(`column ${old.key}`, `column ${old.key} lost its default`);
  }
  for (const column of head.columns) {
    if (!existing.has(column.relation) || !isTable(column.relation)) continue;
    if (!survivingColumns.has(column) && column.notNull && !column.hasDefault) {
      add(`column ${column.key}`, `new NOT NULL column without a default: ${column.key}`);
    }
  }

  /** A unique index is its own object; a constraint is named under its table. */
  const named = (r: Restriction, key: string) =>
    r.type === 'i'
      ? `index ${key.slice(0, key.indexOf('.'))}.${r.name}`
      : `constraint ${key}.${r.name}`;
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
      add(
        named(now, now.relation.key),
        `new ${String(RESTRICTIONS[now.type])} ${now.name} on ${now.relation.key}`,
      );
    }
  }
  // ON CONFLICT in the old application needs its unique rule, on the same columns.
  for (const old of base.restrictions) {
    const relation = successors.get(old.relation);
    if (!relation || !'upxi'.includes(old.type)) continue;
    const now = head.restrictions.find((r) => r.relation === relation && r.name === old.name);
    if (now && plain(now) === plain(old)) continue;
    add(
      named(old, old.relation.key),
      `${now ? 'changed' : 'dropped'} ${String(RESTRICTIONS[old.type])} ${old.name} on ${old.relation.key}`,
    );
  }

  // Tables that had row-level security, followed through a rename and under their old name (where
  // the old application still looks).
  const isolated: [Relation, Relation][] = [];
  for (const old of base.relations.values()) {
    if (!isTable(old) || !old.rls) continue;
    const candidates = new Set([headByOid.get(old.oid), head.relations.get(old.key)]);
    for (const now of candidates) if (now && isTable(now)) isolated.push([old, now]);
  }
  const policyUses = (signature: string) =>
    isolated.some(
      ([old, now]) =>
        base.policyCalls.some((c) => c.relation === old && c.signature === signature) ||
        head.policyCalls.some((c) => c.relation === now && c.signature === signature),
    );

  for (const [signature, old] of base.functions) {
    const now = head.functions.get(signature);
    const object = `function ${signature}`;
    if (!now) {
      add(object, `dropped or renamed function ${signature}`);
      continue;
    }
    const isolation = policyUses(signature);
    const rule = isolation ? 'isolation' : 'contract';
    if (now.result !== old.result) {
      add(object, `changed result type of function ${signature}`, rule);
    }
    if (now.arguments !== old.arguments) {
      add(object, `changed arguments of function ${signature}`, rule);
    }
    if (now.definition === old.definition) continue;
    if (isolation) {
      add(object, `changed function ${signature}, which a policy uses`, rule);
    } else if (base.usedFunctions.has(signature) || head.usedFunctions.has(signature)) {
      add(object, `changed function ${signature}, which a policy, CHECK or default uses`);
    }
  }

  for (const [name, old] of base.types) {
    const now = head.types.get(name);
    if (!now) {
      add(`type ${name}`, `dropped or renamed type ${name}`);
    } else if (old.kind === 'enum') {
      for (const label of old.members) {
        if (!now.members.includes(label))
          add(`type ${name}`, `removed value '${label}' of enum ${name}`);
      }
    } else if (
      now.members.some((c) => !old.members.includes(c)) &&
      base.columns.some((c) => c.dataType === name || c.dataType === `${name}[]`)
    ) {
      add(`type ${name}`, `new constraint on domain ${name}, which existing columns use`);
    }
  }

  // Triggers and rules decide what the old application's statements really do.
  for (const [old, now] of successors) {
    const before = base.hooks.filter((h) => h.relation === old);
    const after = head.hooks.filter((h) => h.relation === now);
    for (const hook of before) {
      const same = after.find((h) => h.kind === hook.kind && h.name === hook.name);
      if (same?.definition === hook.definition) continue;
      const change = same ? 'changed' : 'dropped';
      add(
        `${hook.kind} ${now.key}.${hook.name}`,
        `${change} ${hook.kind} ${hook.name} on ${now.key}`,
      );
    }
    for (const hook of after) {
      if (!before.some((h) => h.kind === hook.kind && h.name === hook.name)) {
        add(`${hook.kind} ${now.key}.${hook.name}`, `new ${hook.kind} ${hook.name} on ${now.key}`);
      }
    }
  }

  // Tenant isolation: switching it off is refused; any change to a policy needs its own word.
  for (const [old, now] of isolated) {
    const table = `table ${old.key}`;
    if (!now.rls) add(table, `row-level security switched off for ${old.key}`, 'never');
    if (old.forceRls && !now.forceRls) {
      add(table, `row-level security no longer forced on ${old.key}`, 'never');
    }
    const before = base.policies.filter((p) => p.relation === old);
    const after = head.policies.filter((p) => p.relation === now);
    const policy = (name: string, change: string) => {
      add(`policy ${old.key}.${name}`, `${change} ${name} on ${old.key}`, 'isolation');
    };
    for (const one of before) {
      const same = after.find((p) => p.name === one.name);
      if (!same) policy(one.name, 'dropped policy');
      else if (same.definition !== one.definition || same.permissive !== one.permissive) {
        policy(one.name, 'changed policy');
      }
    }
    for (const one of after) {
      if (before.some((p) => p.name === one.name)) continue;
      policy(one.name, one.permissive ? 'new permissive policy' : 'new restrictive policy');
    }
  }
  // Switching row-level security on hides rows and refuses writes. Policies of a table that did
  // not have it take effect only then.
  for (const [old, now] of successors) {
    if (!old.rls && now.rls)
      add(`table ${now.key}`, `row-level security switched on for ${now.key}`);
    if (!old.forceRls && now.forceRls) {
      add(`table ${now.key}`, `row-level security forced on ${now.key}`);
    }
    if (old.rls) continue;
    const before = base.policies.filter((p) => p.relation === old);
    const after = head.policies.filter((p) => p.relation === now);
    for (const policy of before) {
      const same = after.find((p) => p.name === policy.name);
      if (same?.definition !== policy.definition || same.permissive !== policy.permissive) {
        add(
          `policy ${now.key}.${policy.name}`,
          `dropped or changed policy ${policy.name} on ${now.key}`,
        );
      }
    }
    for (const policy of after) {
      if (!policy.permissive && !before.some((p) => p.name === policy.name)) {
        add(
          `policy ${now.key}.${policy.name}`,
          `new restrictive policy ${policy.name} on ${now.key}`,
        );
      }
    }
  }

  // A privilege on an object that is gone is reported as the dropped object.
  for (const [privilege, object] of base.privileges) {
    const stillThere =
      head.entries.has(object) ||
      ['relation', 'column', 'function', 'type'].some((k) => head.entries.has(`${k} ${object}`));
    if (stillThere && !head.privileges.has(privilege)) {
      add(kinded(base, object), `privilege revoked: ${privilege}`);
    }
  }

  const blockedBefore = new Set(base.blockedCalls.map((c) => c.text));
  for (const call of head.blockedCalls) {
    if (existing.has(call.relation) && !blockedBefore.has(call.text)) {
      add(`${kindOf(call.relation)} ${call.relation.key}`, call.text);
    }
  }
  return [...found.values()].sort((a, b) => (a.text < b.text ? -1 : 1));
}

/**
 * Objects that differ between two ways of building what should be the same schema. A repair of an
 * out-of-order migration adds its columns later, so there only their order may differ.
 */
export function differences(
  one: Snapshot,
  other: Snapshot,
  { ignoreColumnOrder = false } = {},
): string[] {
  const comparable = (key: string, state: string | undefined) =>
    ignoreColumnOrder && key.startsWith('column ')
      ? state?.replace(/"position":"\d+",?/, '')
      : state;
  const keys = new Set([...one.entries.keys(), ...other.entries.keys()]);
  return [...keys]
    .filter((k) => comparable(k, one.entries.get(k)) !== comparable(k, other.entries.get(k)))
    .sort();
}

/**
 * A view carries the default privileges of tables, reads with its owner's rights unless told
 * otherwise, and cannot have row-level security. So in every schema it must run as its caller and
 * be listed. A materialized view never can.
 */
export function forbiddenViews(snapshot: Snapshot, listed: readonly string[]): string[] {
  return [...snapshot.relations.values()]
    .filter((r) => r.kind === 'v' || r.kind === 'm')
    .filter((r) => r.kind === 'm' || !r.securityInvoker || !listed.includes(r.key))
    .map((r) =>
      r.kind === 'm'
        ? `materialized view ${r.key} is not allowed`
        : `view ${r.key} is not allowed: it needs security_invoker = true and an entry in allowed-views.txt`,
    )
    .sort();
}
