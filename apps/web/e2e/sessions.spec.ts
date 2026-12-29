/** Who sees which tenant, what a second tab notices, and addresses that lead nowhere else. */
import type { Page } from '@playwright/test';
import { createTranslator, type Translator } from '../src/i18n/index.ts';
import { expect, expectSound, passwordOf, test } from './support.ts';

const { t } = createTranslator('tr');
const FIRST = 'Acme Demo Hizmetleri';
const SECOND = 'Borea Demo Danışmanlık';

async function signIn(page: Page, email: string, words: Translator['t'] = t): Promise<void> {
  await page.getByLabel(words('signIn.email')).fill(email);
  // Typed, not filled: the call log of a failed `fill` repeats the value. The field is left out of
  // the page's markup (src/ui/sign-in.tsx), and nothing asserts on it while it holds a password.
  await page.getByLabel(words('signIn.password'), { exact: true }).focus();
  await page.keyboard.insertText(passwordOf(email));
  await page.keyboard.press('Enter');
}

const tenantName = (page: Page) => page.getByRole('definition').first();

for (const [email, own, foreign] of [
  ['manager@acme-demo.example', FIRST, SECOND],
  ['manager@borea-demo.example', SECOND, FIRST],
] as const) {
  test(`${email} sees the own tenant`, async ({ page }) => {
    await page.goto('/sign-in');
    await signIn(page, email);
    await expect(tenantName(page)).toHaveText(own);
    await expect(page.getByRole('banner')).toContainText(own);
    await expect(page.locator('body')).not.toContainText(foreign);
    // One membership: there is nothing to switch to.
    await expect(page.getByRole('link', { name: t('shell.switchWorkspaceLabel') })).toHaveCount(0);
  });
}

test('somebody without a tenant is told so and can sign out', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'unaffiliated@example.org');
  await expect(page.getByRole('heading', { level: 1, name: t('tenant.noneTitle') })).toBeVisible();
  await expectSound(page);
  await page.getByRole('button', { name: t('common.signOut') }).click();
  await expect(page).toHaveURL('/sign-in');
});

test('an unknown address is a page of the shell; a redirect stays within the app', async ({
  page,
}) => {
  await page.goto('/no/such/page');
  await expect(page).toHaveURL('/sign-in?redirect=%2Fno%2Fsuch%2Fpage');
  await signIn(page, 'manager@acme-demo.example');
  await expect(page).toHaveURL('/no/such/page');
  await expect(page.getByRole('heading', { level: 1, name: t('notFound.title') })).toBeVisible();
  await expect(page.getByRole('navigation')).toBeVisible();
  await expectSound(page);

  await page.goto('/sign-in?redirect=https%3A%2F%2Fexample.org%2F');
  await expect(page).toHaveURL('/');
});

/** The cases that a second tab and an ended session bring, on a wide screen and on a small one. */
for (const { locale, width } of [
  { locale: 'tr', width: 1280 },
  { locale: 'en', width: 360 },
] as const) {
  test.describe(`${locale}, ${String(width)} px`, () => {
    test.use({ viewport: { width, height: 800 } });
    const { t } = createTranslator(locale);
    // The installation's language: what the person has not chosen.
    test.beforeEach(async ({ context }) => {
      await context.route('**/config.json', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ apiBaseUrl: '/api/v1', defaultLocale: locale }),
        }),
      );
    });

    test('a second tab follows a switch and a sign-out, and never shows two tenants', async ({
      context,
      page,
    }) => {
      await page.goto('/sign-in');
      await signIn(page, 'shared@example.org', t);
      await page.getByRole('button', { name: FIRST }).click();
      await expect(tenantName(page)).toHaveText(FIRST);

      const other = await context.newPage();
      await other.goto('/');
      await expect(tenantName(other)).toHaveText(FIRST);
      await other.getByRole('link', { name: t('shell.switchWorkspaceLabel') }).click();
      await other.getByRole('button', { name: SECOND }).click();
      await expect(tenantName(other)).toHaveText(SECOND);

      await expect(tenantName(page)).toHaveText(SECOND);
      await expect(page.getByRole('banner')).toContainText(SECOND);
      await expect(page.locator('body')).not.toContainText(FIRST);

      await other.getByRole('button', { name: /Sami/ }).click();
      await other.getByRole('button', { name: t('common.signOut') }).click();
      await expect(page.getByRole('heading', { level: 1, name: t('signIn.title') })).toBeVisible();
      await expect(page.locator('body')).not.toContainText(SECOND);
    });

    test('a session that ends elsewhere leads to the sign-in page, which says so', async ({
      context,
      page,
    }) => {
      await page.goto('/sign-in');
      await signIn(page, 'manager@acme-demo.example', t);
      await expect(tenantName(page)).toHaveText(FIRST);
      await context.clearCookies();
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await expect(page.getByRole('main').getByText(t('signIn.expired'))).toBeVisible();
      await expect(page.locator('body')).not.toContainText(FIRST);
      await expectSound(page);
    });
  });
}

test('the installation chooses the language, and a broken configuration is explained', async ({
  page,
}) => {
  const config = (body: string) =>
    page.route('**/config.json', (route) =>
      route.fulfill({ contentType: 'application/json', body }),
    );
  await config('{"apiBaseUrl":"/api/v1","defaultLocale":"en"}');
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();

  await config('{"defaultLocale":"en"}');
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('config.json');
  await expectSound(page);
});

test('no server is told apart from no session', async ({ page }) => {
  await page.route('**/api/v1/session', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('main .notice-error')).toContainText(t('error.network'));
  await expect(page.locator('#app > [role="status"]')).toHaveText(t('error.network'));
  await page.unroute('**/api/v1/session');
  await page.getByRole('button', { name: t('common.retry') }).click();
  await expect(page).toHaveURL('/sign-in');
});
