/** The header with long names, from 320 px to wide, and with text at twice its size. */
import { createTranslator } from '../src/i18n/index.ts';
import { expect, expectSound, headerProblems, passwordOf, test } from './support.ts';

const { t } = createTranslator('tr');

/** 80 and 42 characters, synthetic. */
const TENANT = 'Akdeniz Örnek Danışmanlık ve Yönetim Hizmetleri Sanayi Ticaret Limited Şirketi A';
const PERSON = 'Gülümser Şahsenem Kurmacaoğlu-Hayalperestı';

const SIZES = [
  { width: 320, text: '100%' },
  { width: 360, text: '100%' },
  { width: 768, text: '100%' },
  { width: 1024, text: '100%' },
  { width: 1280, text: '100%' },
  { width: 1280, text: '200%' },
] as const;

for (const { width, text } of SIZES) {
  for (const names of ['seed', 'long'] as const) {
    test(`header at ${String(width)} px, text ${text}, ${names} names`, async ({ page }) => {
      expect([TENANT.length, PERSON.length]).toEqual([80, 42]);
      await page.setViewportSize({ width, height: 800 });
      if (names === 'long') {
        // The real answers, with longer names.
        await page.route('**/api/v1/session**', async (route) => {
          const answer = await route.fetch();
          const body = await answer.text();
          await route.fulfill({
            response: answer,
            body: body.replaceAll('Borea Demo Danışmanlık', TENANT).replace('Sami Ortakçı', PERSON),
          });
        });
        await page.route('**/api/v1/tenant', async (route) => {
          const answer = await route.fetch();
          const body = await answer.text();
          await route.fulfill({
            response: answer,
            body: body.replace('Borea Demo Danışmanlık', TENANT),
          });
        });
      }
      await page.goto('/sign-in');
      await page.getByLabel(t('signIn.email')).fill('shared@example.org');
      await page.getByLabel(t('signIn.password'), { exact: true }).focus();
      await page.keyboard.insertText(passwordOf('shared@example.org'));
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: /borea-demo/ }).click();
      await expect(page.getByRole('definition').first()).toBeVisible();
      await page.addStyleTag({ content: `html { font-size: ${text} }` });
      expect(await headerProblems(page)).toEqual([]);
      await expectSound(page);
    });
  }
}
