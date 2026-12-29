/**
 * Where the focus goes when what had it is gone or busy: never to nothing. And a second press while
 * something is under way sends no second request. Keys only.
 */
import type { Page, Route } from '@playwright/test';
import { createTranslator } from '../src/i18n/index.ts';
import { expect, expectSound, operate, passwordOf, tabTo, test } from './support.ts';

const { t } = createTranslator('tr');
const EMAIL = 'shared@example.org';
const SECOND = /borea-demo/;

const failure = {
  status: 503,
  contentType: 'application/json',
  body: '{"error":{"code":"UNAVAILABLE","requestId":"01900000-0000-7000-8000-000000000000"}}',
};

/** Holds the requests of one method to `url`: each waits until the test answers it. */
async function hold(page: Page, url: string, method: string) {
  const waiting: Route[] = [];
  let sent = 0;
  await page.route(url, async (route) => {
    if (route.request().method() !== method) {
      await route.fallback();
      return;
    }
    sent += 1;
    waiting.push(route);
  });
  return {
    sent: () => sent,
    next: async (): Promise<Route> => {
      await expect.poll(() => waiting.length).toBeGreaterThan(0);
      return waiting.shift() as Route;
    },
  };
}

const nothingFocused = (page: Page) =>
  page.evaluate(() => document.activeElement === null || document.activeElement === document.body);

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const notice = (page: Page) => page.locator('main .notice-error');
const live = (page: Page) => page.locator('#app > [role="status"]');

async function typeSignIn(page: Page): Promise<void> {
  await tabTo(page, page.getByLabel(t('signIn.email')));
  await page.keyboard.type(EMAIL);
  await tabTo(page, page.getByLabel(t('signIn.password'), { exact: true }));
  await page.keyboard.insertText(passwordOf(EMAIL));
  await tabTo(page, button(page, t('signIn.submit')));
}

async function signInAndChoose(page: Page): Promise<void> {
  await page.goto('/sign-in');
  await typeSignIn(page);
  await page.keyboard.press('Enter');
  await operate(page, page.getByRole('button', { name: /acme-demo/ }));
  await expect(page.getByRole('definition').first()).toBeVisible();
}

test('sign-in under way keeps the focus, says so and sends once', async ({ page }) => {
  const posts = await hold(page, '**/api/v1/session', 'POST');
  await page.goto('/sign-in');
  await typeSignIn(page);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const submit = button(page, t('signIn.submitting'));
  await expect(submit).toBeFocused();
  await expect(submit).toHaveAttribute('aria-disabled', 'true');
  await expect(live(page)).toHaveText(t('signIn.submitting'));
  expect(posts.sent()).toBe(1);
  await (await posts.next()).continue();
  await expect(page).toHaveURL('/select-tenant');
});

test('a switch under way and a refused one keep the focus', async ({ page }) => {
  await signInAndChoose(page);
  await operate(page, page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }));
  const puts = await hold(page, '**/api/v1/session/active-tenant', 'PUT');
  const card = page.getByRole('button', { name: SECOND });
  await operate(page, card);
  await page.keyboard.press('Enter');
  await expect(card).toBeFocused();
  await expect(card).toHaveAttribute('aria-busy', 'true');
  await expect(card).toContainText(t('tenant.switching'));
  await expect(live(page)).toContainText(t('tenant.switching'));
  await expect(button(page, t('common.signOut'))).toHaveAttribute('aria-disabled', 'true');
  expect(puts.sent()).toBe(1);
  await (await puts.next()).fulfill(failure);
  await expect(notice(page)).toBeFocused();
  await expect(notice(page)).toContainText(t('error.UNAVAILABLE'));
  await expectSound(page);
});

test('leaving the switcher during a switch that fails ends in the loaded page', async ({
  page,
}) => {
  await signInAndChoose(page);
  await operate(page, page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }));
  const puts = await hold(page, '**/api/v1/session/active-tenant', 'PUT');
  await operate(page, page.getByRole('button', { name: SECOND }));
  const route = await puts.next();
  await page.getByRole('link', { name: t('tenant.back') }).click();
  await expect(page).toHaveURL('/');
  await route.fulfill(failure);
  await expect(page.getByRole('definition').first()).toHaveText('Acme Demo Hizmetleri');
  await expect(page.getByRole('alert')).toContainText(t('error.UNAVAILABLE'));
  // The notice goes with the next navigation.
  await page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }).click();
  await page.getByRole('link', { name: t('tenant.back') }).click();
  await expect(page.getByRole('definition').first()).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a retry of the start page that fails again, then succeeds', async ({ page }) => {
  await signInAndChoose(page);
  await page.route('**/api/v1/tenant', (route) => route.fulfill(failure));
  await page.reload();
  await operate(page, button(page, t('common.retry')));
  await expect(notice(page)).toBeFocused();
  await page.unroute('**/api/v1/tenant');
  const reads = await hold(page, '**/api/v1/tenant', 'GET');
  await operate(page, button(page, t('common.retry')));
  await page.keyboard.press('Enter');
  await expect(heading(page)).toBeFocused();
  await (await reads.next()).continue();
  await expect(page.getByRole('definition').first()).toBeVisible();
  await expect(heading(page)).toBeFocused();
  expect(reads.sent()).toBe(1);
});

test('a retry where no server answers, then succeeds', async ({ page }) => {
  await page.route('**/api/v1/session', (route) => route.abort());
  await page.goto('/');
  await operate(page, button(page, t('common.retry')));
  await expect(notice(page)).toBeFocused();
  await page.unroute('**/api/v1/session');
  const reads = await hold(page, '**/api/v1/session', 'GET');
  await operate(page, button(page, t('common.retry')));
  await page.keyboard.press('Enter');
  await expect(button(page, t('common.retry'))).toBeFocused();
  await (await reads.next()).continue();
  await expect(page).toHaveURL('/sign-in');
  await expect(heading(page)).toBeFocused();
  expect(reads.sent()).toBe(1);
});

test('a sign-out under way keeps the focus and sends once', async ({ page }) => {
  await signInAndChoose(page);
  await operate(page, page.getByRole('button', { name: /Hesap menüsü/ }));
  const deletes = await hold(page, '**/api/v1/session', 'DELETE');
  await operate(page, button(page, t('common.signOut')));
  await page.keyboard.press('Enter');
  await expect(button(page, t('common.signingOut'))).toBeFocused();
  expect(deletes.sent()).toBe(1);
  await (await deletes.next()).abort();
  await expect(page.getByRole('alert')).toContainText(t('error.network'));
  expect(await nothingFocused(page)).toBe(false);
  // Answered questions about the session and the tenant take the notice away.
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('with many tenants the ways out come first and progress shows in the card', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signInAndChoose(page);
  // The real answer, with 28 more memberships.
  await page.route('**/api/v1/session', async (route) => {
    const answer = await route.fetch();
    const view = (await answer.json()) as { memberships: unknown[] };
    for (let index = 10; index < 38; index += 1) {
      view.memberships.push({
        id: `01900000-0000-7000-8000-0000000000${String(index)}`,
        tenant: { name: `Örnek Alan ${String(index)}`, slug: `ornek-${String(index)}` },
      });
    }
    await route.fulfill({ response: answer, body: JSON.stringify(view) });
  });
  await page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }).click();
  await expect(page.locator('.choice')).toHaveCount(30);
  await expect(page.getByRole('link', { name: t('tenant.back') })).toBeInViewport();
  await expect(button(page, t('common.signOut'))).toBeInViewport();
  const puts = await hold(page, '**/api/v1/session/active-tenant', 'PUT');
  const fifth = page.locator('.choice').nth(4);
  await fifth.click();
  await expect(fifth.locator('.choice-progress')).toBeInViewport();
  await expectSound(page);
  await (await puts.next()).fulfill(failure);
  await expect(notice(page)).toBeFocused();
  await expect(notice(page)).toBeInViewport();
  // The session is still being asked for after the refusal: that answer is not this test's matter.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('checking again for a workspace says what came of it', async ({ page }) => {
  await page.goto('/sign-in');
  await tabTo(page, page.getByLabel(t('signIn.email')));
  await page.keyboard.type('unaffiliated@example.org');
  await tabTo(page, page.getByLabel(t('signIn.password'), { exact: true }));
  await page.keyboard.insertText(passwordOf('unaffiliated@example.org'));
  await page.keyboard.press('Enter');
  await operate(page, button(page, t('tenant.checkAgain')));
  await expect(page.getByRole('main').getByText(t('tenant.stillNone'))).toBeVisible();
  await expect(live(page)).toHaveText(t('tenant.stillNone'));
  await expect(button(page, t('tenant.checkAgain'))).toBeFocused();
});

async function signInWithoutWorkspace(page: Page): Promise<void> {
  await page.goto('/sign-in');
  await tabTo(page, page.getByLabel(t('signIn.email')));
  await page.keyboard.type('unaffiliated@example.org');
  await tabTo(page, page.getByLabel(t('signIn.password'), { exact: true }));
  await page.keyboard.insertText(passwordOf('unaffiliated@example.org'));
  await page.keyboard.press('Enter');
  await expect(button(page, t('tenant.checkAgain'))).toBeVisible();
}

/** Aborts the sign-out: the server never confirms it. */
const failSignOut = (page: Page) =>
  page.route('**/api/v1/session', (route) =>
    route.request().method() === 'DELETE' ? route.abort() : route.fallback(),
  );

test('a failed sign-out on the switcher and without a workspace is read out', async ({ page }) => {
  await signInAndChoose(page);
  await operate(page, page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }));
  await failSignOut(page);
  await operate(page, button(page, t('common.signOut')));
  await expect(notice(page)).toBeFocused();
  await expect(notice(page)).toContainText(t('error.network'));

  await page.context().clearCookies();
  await page.unroute('**/api/v1/session');
  await signInWithoutWorkspace(page);
  await failSignOut(page);
  await operate(page, button(page, t('common.signOut')));
  await expect(notice(page)).toBeFocused();
  await expect(notice(page)).toContainText(t('error.network'));
});

test('a failed check for a workspace says that it failed', async ({ page }) => {
  await signInWithoutWorkspace(page);
  await page.route('**/api/v1/session', (route) => route.abort());
  await operate(page, button(page, t('tenant.checkAgain')));
  await expect(notice(page)).toBeFocused();
  await expect(notice(page)).toContainText(t('error.network'));
  await expectSound(page);
});

test('leaving the switcher during a switch that succeeds keeps the focus', async ({ page }) => {
  await signInAndChoose(page);
  await operate(page, page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }));
  const puts = await hold(page, '**/api/v1/session/active-tenant', 'PUT');
  await operate(page, page.getByRole('button', { name: SECOND }));
  const route = await puts.next();
  await operate(page, page.getByRole('link', { name: t('tenant.back') }));
  await expect(heading(page)).toBeFocused();
  await route.continue();
  await expect(page.getByRole('definition').first()).toHaveText('Borea Demo Danışmanlık');
  await expect(heading(page)).toBeFocused();
});

test('a focused notice that the window clears leaves the focus at the heading', async ({
  page,
}) => {
  await signInAndChoose(page);
  await operate(page, page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }));
  await page.route('**/api/v1/session/active-tenant', (route) => route.fulfill(failure));
  await operate(page, page.getByRole('button', { name: SECOND }));
  await expect(notice(page)).toBeFocused();
  // Back at the window: the session is asked for, answered, and the notice goes.
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(notice(page)).toHaveCount(0);
  await expect(heading(page)).toBeFocused();
});

test('the links of the error summary show the field and leave no history entry', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 240 });
  // Something of the same origin to go back to.
  await page.goto('/config.json');
  await page.goto('/sign-in');
  const email = page.getByLabel(t('signIn.email'), { exact: true });
  const password = page.getByLabel(t('signIn.password'), { exact: true });
  const link = (name: string) => page.getByRole('link', { name, exact: true });
  await operate(page, button(page, t('signIn.submit')));
  await expect(notice(page)).toBeFocused();
  const entries = await page.evaluate(() => history.length);

  for (const [name, field] of [
    [t('signIn.passwordMissing'), password],
    [t('signIn.emailMissing'), email],
  ] as const) {
    await link(name).focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 0.9 });
  }
  await expect(page).toHaveURL('/sign-in');
  expect(await page.evaluate(() => history.length)).toBe(entries);

  // With a modifier key the link is still a link, and this page stays as it was.
  const opened = context.waitForEvent('page');
  await link(t('signIn.passwordMissing')).click({ modifiers: ['ControlOrMeta'] });
  await (await opened).close();
  await expect(page).toHaveURL('/sign-in');
  expect(await page.evaluate(() => history.length)).toBe(entries);

  // One Back leaves the page.
  await email.focus();
  await page.keyboard.press('Tab');
  await page.goBack();
  await expect(page).toHaveURL('/config.json');
});

test('a followed link starts at the top, and Back returns to where the page was', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await page.goto('/no/such/page');
  await tabTo(page, page.getByLabel(t('signIn.email')));
  await page.keyboard.type('manager@acme-demo.example');
  await tabTo(page, page.getByLabel(t('signIn.password'), { exact: true }));
  await page.keyboard.insertText(passwordOf('manager@acme-demo.example'));
  await page.keyboard.press('Enter');
  const missing = page.getByRole('heading', { level: 1, name: t('notFound.title') });
  await expect(missing).toBeVisible();

  const scrolled = () => page.evaluate(() => Math.round(scrollY));
  await tabTo(page, page.getByRole('link', { name: t('notFound.home') }));
  await page.evaluate(() => {
    scrollTo(0, document.documentElement.scrollHeight);
  });
  const before = await scrolled();
  expect(before).toBeGreaterThan(0);

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/');
  await expect(heading(page)).toBeFocused();
  await expect.poll(scrolled).toBe(0);
  await expect(heading(page)).toBeInViewport();

  await page.goBack();
  await expect(missing).toBeVisible();
  await expect.poll(scrolled).toBe(before);
});
