/** Vitest `globalSetup`: one seeded template for the whole run (seeded.ts). */
import { createSeededTemplate, TEMPLATE_VARIABLE } from './seeded.ts';

export default async function setup(): Promise<() => Promise<void>> {
  const template = await createSeededTemplate();
  // Test workers start after this and inherit it.
  process.env[TEMPLATE_VARIABLE] = template.name;
  return async () => {
    Reflect.deleteProperty(process.env, TEMPLATE_VARIABLE);
    await template.drop();
  };
}
