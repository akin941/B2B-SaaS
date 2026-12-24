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

/**
 * Whether the page's HTML holds the value of the password field, where a failing assertion, a
 * snapshot or any other reader of the page would find it. Only yes or no leaves the page.
 */
export function passwordInMarkup(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [...document.querySelectorAll('input')].some(
      (field) =>
        field.autocomplete === 'current-password' && (field.getAttribute('value') ?? '') !== '',
    ),
  );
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
      // A failed assertion on a part of the page carries an accessibility snapshot of it, which
      // holds a password field's text whatever the markup says. It goes to `error-context.md`.
      for (const error of testInfo.errors) delete (error as { errorContext?: string }).errorContext;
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

/**
 * A wider font than this machine's, on any machine: the app takes the fonts of the system, and they
 * differ in width. About 15 % more, which is past the wide ones (DejaVu Sans, Verdana).
 */
export const WIDE_TEXT = '*, *::before, *::after { letter-spacing: 0.08em !important; }';

/**
 * The header keeps its promise: the tenant name is readable, nothing lies over anything else and
 * nothing is pushed off the screen. Clipped or covered text does not scroll, so it is measured.
 */
export function headerProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const parts = [
      '.brand-mark',
      '.brand-name',
      '.workspace-name',
      '.workspace-switch',
      '.language',
      '.user-toggle',
    ].flatMap((selector) => {
      const element = document.querySelector<HTMLElement>(`header ${selector}`);
      const box = element?.getBoundingClientRect();
      // A part that is hidden from the eye is one pixel wide.
      return element && box && box.width > 1 ? [{ selector, element, box }] : [];
    });
    for (const [index, one] of parts.entries()) {
      if (one.box.left < 0 || one.box.right > document.documentElement.clientWidth) {
        problems.push(`${one.selector} is off the screen`);
      }
      for (const other of parts.slice(index + 1)) {
        const wide =
          Math.min(one.box.right, other.box.right) - Math.max(one.box.left, other.box.left);
        const high =
          Math.min(one.box.bottom, other.box.bottom) - Math.max(one.box.top, other.box.top);
        if (wide > 1 && high > 1) problems.push(`${one.selector} overlaps ${other.selector}`);
      }
    }
    const name = document.querySelector<HTMLElement>('header .workspace-name');
    const visible = name?.clientWidth ?? 0;
    if (!name || visible < Math.min(name.scrollWidth, 160)) {
      problems.push(`the tenant name shows ${String(visible)}px`);
    } else if (name.scrollWidth > visible && name.title !== name.textContent) {
      problems.push('the cut tenant name is not reachable');
    }
    return problems;
  });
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
