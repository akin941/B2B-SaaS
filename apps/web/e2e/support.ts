/** What every browser test has: the fixture users, a watched browser and keyboard helpers. */
import {
  expect,
  test as base,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PASSWORDS = join(import.meta.dirname, '../../../infra/compose/.secrets/fixture-users.json');

/** The synthetic people of `pnpm db:seed`; the passwords are of this database alone. */
export function passwordOf(email: string): string {
  const passwords = JSON.parse(readFileSync(PASSWORDS, 'utf8')) as Record<string, string>;
  const password = passwords[email];
  if (password === undefined) throw new Error(`no password for ${email}: seed the database`);
  return password;
}

/** Collects what no screen may do: ask another host, or throw. */
export function watch(context: BrowserContext, own: string) {
  const foreign: string[] = [];
  const errors: string[] = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol !== 'data:' && url.origin !== own) foreign.push(url.origin);
  });
  context.on('weberror', (error) => errors.push(error.error().message));
  return { foreign, errors };
}

export const test = base.extend<{ watched: undefined }>({
  watched: [
    async ({ context, baseURL }, use, testInfo) => {
      const { foreign, errors } = watch(context, new URL(baseURL ?? '').origin);
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus) {
        for (const [index, page] of context.pages().entries()) {
          await page.evaluate(() => {
            for (const field of document.querySelectorAll('input')) {
              if (field.autocomplete === 'current-password') field.value = '';
            }
          });
          await page.screenshot({ path: testInfo.outputPath(`failure-${String(index)}.png`) });
        }
      }
      expect(foreign, 'requests to another host').toEqual([]);
      expect(errors, 'errors in the page').toEqual([]);
    },
    { auto: true },
  ],
});

/** Presses Tab until `target` has the focus: it is reached by keyboard or the test fails. */
export async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 25; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target, 'not reachable with Tab').toBeFocused();
}

/** Tab to `target` and press `key`. */
export async function operate(page: Page, target: Locator, key = 'Enter'): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

/** What holds on every screen: it fits, it has its landmarks, and every control has a name. */
export function soundnessProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const over = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (over > 0) problems.push(`scrolls sideways by ${String(over)}px`);
    for (const [selector, count] of [
      ['h1', 1],
      ['main', 1],
    ] as const) {
      const actual = document.querySelectorAll(selector).length;
      if (actual !== count) problems.push(`${String(actual)} of ${selector}`);
    }
    for (const control of document.querySelectorAll<HTMLElement>('a, button, input')) {
      if (control.closest('[hidden]')) continue;
      const name =
        control.getAttribute('aria-label') ??
        (control instanceof HTMLInputElement
          ? [...(control.labels ?? [])].map((label) => label.textContent).join('')
          : control.textContent);
      if (name.trim() === '') problems.push(`no name: ${control.outerHTML.slice(0, 80)}`);
    }
    return problems;
  });
}

export async function expectSound(page: Page): Promise<void> {
  expect(await soundnessProblems(page)).toEqual([]);
}

/** The visible edge of the focus: an element that has it shows an outline. */
export async function expectVisibleFocus(page: Page): Promise<void> {
  const style = await page.evaluate(() => {
    const element = document.activeElement;
    return element ? getComputedStyle(element).outlineStyle : 'nothing focused';
  });
  expect(style).toBe('solid');
}

export { expect };
