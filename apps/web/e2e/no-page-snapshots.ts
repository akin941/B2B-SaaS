/**
 * Removes Playwright's `error-context.md` files after the run. A failed assertion on a part of the
 * page that holds the password field writes its snapshot there, taken from the accessibility tree,
 * which holds the field's text whatever the markup says. No setting turns that snapshot off.
 */
import { globSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

export default function removePageSnapshots(): void {
  const results = resolve(import.meta.dirname, '../browser-results');
  for (const file of globSync('**/error-context.md', { cwd: results })) rmSync(join(results, file));
}
