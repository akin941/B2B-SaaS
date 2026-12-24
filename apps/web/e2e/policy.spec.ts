/**
 * The app works under a strict content security policy and nothing in it tries what the policy
 * forbids. The policy is the one that README.md names for the deployment.
 */
import { createTranslator } from '../src/i18n/index.ts';
import { expect, passwordOf, test } from './support.ts';

const { t } = createTranslator('tr');

const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
].join('; ');

test('sign-in, the start page and sign-out under a strict policy', async ({ page }) => {
  const violations: string[] = [];
  await page.exposeFunction('reportViolation', (text: string) => violations.push(text));
  await page.addInitScript(() => {
    addEventListener('securitypolicyviolation', (event) => {
      const report = window as unknown as { reportViolation: (text: string) => void };
      report.reportViolation(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  await page.route('**/sign-in', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({
      response: answer,
      headers: { ...answer.headers(), 'content-security-policy': POLICY },
    });
  });
  const document = await page.goto('/sign-in');
  expect(document?.headers()['content-security-policy']).toBe(POLICY);
  await page.getByLabel(t('signIn.email'), { exact: true }).fill('manager@acme-demo.example');
  await page.getByLabel(t('signIn.password'), { exact: true }).focus();
  await page.keyboard.insertText(passwordOf('manager@acme-demo.example'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('definition').first()).toBeVisible();
  await page.getByRole('button', { name: /Hesap menüsü/ }).click();
  await page.getByRole('button', { name: t('common.signOut') }).click();
  await expect(page).toHaveURL('/sign-in');
  expect(violations).toEqual([]);
});

test('an address that cannot be decoded leads to the start page', async ({ page }) => {
  await page.goto('/sign-in?redirect=%2F%25zz');
  await page.getByLabel(t('signIn.email'), { exact: true }).fill('manager@acme-demo.example');
  await page.getByLabel(t('signIn.password'), { exact: true }).focus();
  await page.keyboard.insertText(passwordOf('manager@acme-demo.example'));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('definition').first()).toBeVisible();
});
