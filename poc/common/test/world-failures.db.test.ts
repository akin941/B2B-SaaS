// What `createPocWorld`, `reset()` and `close()` leave behind when a step fails. The database
// module and `createDb` are wrapped, not replaced: every call reaches the real one unless a test
// makes it fail.
import type * as Bootstrap from '@aibos/db/bootstrap';
import type * as TestSupport from '@aibos/db/test-support';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPocWorld, databasesOf, type PocWorld } from '../src/world.ts';

const state = vi.hoisted(() => ({
  /** Every scratch database made here. */
  made: [] as string[],
  /** Names whose `drop()` fails once. */
  undroppable: new Set<string>(),
  opens: 0,
  /** The `createDb` call that fails, counted from 1. */
  failingOpen: 0,
}));

vi.mock('@aibos/db/test-support', async (original) => {
  const real = await original<typeof TestSupport>();
  return {
    ...real,
    createScratchDatabase: async (
      ...args: Parameters<typeof TestSupport.createScratchDatabase>
    ) => {
      const scratch = await real.createScratchDatabase(...args);
      state.made.push(scratch.name);
      return {
        ...scratch,
        drop: () =>
          state.undroppable.delete(scratch.name)
            ? Promise.reject(new Error('drop refused'))
            : scratch.drop(),
      };
    },
  };
});

vi.mock('@aibos/db/bootstrap', async (original) => {
  const real = await original<typeof Bootstrap>();
  return {
    ...real,
    createDb: (config: Bootstrap.DbConfig) => {
      state.opens += 1;
      return state.opens === state.failingOpen
        ? Promise.reject(new Error('open refused'))
        : real.createDb(config);
    },
  };
});

/** The databases made here that still exist. */
async function left(world: PocWorld): Promise<string[]> {
  const client = await databasesOf(world).template.connect('superuser');
  try {
    const { rows } = await client.query<{ datname: string }>(
      'SELECT datname FROM pg_catalog.pg_database WHERE datname = ANY ($1) ORDER BY 1',
      [state.made],
    );
    return rows.map((row) => row.datname);
  } finally {
    await client.end();
  }
}

const namesOf = (world: PocWorld) => {
  const { template, current } = databasesOf(world);
  return [template.name, current.name].toSorted();
};

afterEach(() => {
  Object.assign(state, { made: [], opens: 0, failingOpen: 0 });
  state.undroppable.clear();
});

describe('a failing step of the world', () => {
  it('leaves no database behind when the first Db cannot be opened', async () => {
    // The first opens the template for seeding, the second the working copy.
    state.failingOpen = 2;
    await expect(createPocWorld()).rejects.toThrow('open refused');
    state.failingOpen = 0;
    const made = [...state.made];
    const probe = await createPocWorld();
    try {
      state.made = [...made, ...state.made];
      expect(await left(probe)).toEqual(namesOf(probe));
    } finally {
      await probe.close();
    }
  });

  it('leaves the world as it was when reset cannot open the new Db', async () => {
    const world = await createPocWorld();
    try {
      const before = namesOf(world);
      const snapshot = await world.snapshot('acme_demo');
      state.failingOpen = state.opens + 1;
      await expect(world.reset()).rejects.toThrow('open refused');
      expect(namesOf(world)).toEqual(before);
      expect(await left(world)).toEqual(before);
      expect(await world.snapshot('acme_demo')).toEqual(snapshot);
      await world.reset();
      expect(await left(world)).toEqual(namesOf(world));
    } finally {
      await world.close();
    }
  });

  it('seeds nothing again when the copy fails for another reason than a missing template', async () => {
    const world = await createPocWorld();
    const { template } = databasesOf(world);
    // A template that somebody is connected to cannot be copied.
    const holder = await template.connect('superuser');
    holder.on('error', () => undefined);
    try {
      const made = state.made.length;
      await expect(world.reset()).rejects.toMatchObject({ code: '55006' });
      expect(state.made).toHaveLength(made);
      expect(databasesOf(world).template.name).toBe(template.name);
    } finally {
      await holder.end().catch(() => undefined);
      await world.close();
    }
  });

  it('drops the template although the working database cannot be dropped', async () => {
    const world = await createPocWorld();
    const { template, current } = databasesOf(world);
    const probe = await createPocWorld();
    try {
      state.undroppable.add(current.name);
      await expect(world.close()).rejects.toThrow('drop refused');
      expect(await left(probe)).not.toContain(template.name);
      expect(await left(probe)).toContain(current.name);
    } finally {
      await current.drop();
      await probe.close();
    }
  });
});
