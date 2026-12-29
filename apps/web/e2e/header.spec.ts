/** The header with long names, from 320 px to wide, and with text at twice its size. */
import { createTranslator } from '../src/i18n/index.ts';
import { expect, expectSound, headerProblems, passwordOf, test, WIDE_TEXT } from './support.ts';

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

// One sign-in for all sizes: the server allows a person only so many in a quarter of an hour.
for (const names of ['seed', 'long'] as const) {
  test(`header at every width and text size, ${names} names`, async ({ page }) => {
    expect([TENANT.length, PERSON.length]).toEqual([80, 42]);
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
    const style = await page.addStyleTag({ content: WIDE_TEXT });
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectSound(page);
    await page.getByLabel(t('signIn.email'), { exact: true }).fill('shared@example.org');
    await page.getByLabel(t('signIn.password'), { exact: true }).focus();
    await page.keyboard.insertText(passwordOf('shared@example.org'));
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /borea-demo/ }).click();
    await expect(page.getByRole('definition').first()).toBeVisible();
    // With this machine's font, then with a wider one.
    for (const wide of ['', WIDE_TEXT]) {
      for (const { width, text } of SIZES) {
        const size = `${String(width)} px, text ${text}${wide === '' ? '' : ', wide font'}`;
        await page.setViewportSize({ width, height: 800 });
        await style.evaluate((element, css) => {
          element.textContent = css;
        }, `html { font-size: ${text} } ${wide}`);
        expect.soft(await headerProblems(page), size).toEqual([]);
        await expectSound(page);
      }
    }
    // The panel of the account and the switcher, with the wide font.
    await style.evaluate((element, css) => {
      element.textContent = css;
    }, WIDE_TEXT);
    for (const width of [320, 360, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await page.getByRole('button', { name: /Hesap menüsü/ }).click();
      await expect(page.getByRole('button', { name: t('common.signOut') })).toBeInViewport();
      await expectSound(page);
      await page.keyboard.press('Escape');
      await page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }).click();
      await expect(page.locator('.choice')).toHaveCount(2);
      await expectSound(page);
      await page.getByRole('link', { name: t('tenant.back') }).click();
      await expect(page.getByRole('definition').first()).toBeVisible();
    }
  });
}

test('the screen without a workspace holds a wide font', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/sign-in');
  await page.addStyleTag({ content: WIDE_TEXT });
  await page.getByLabel(t('signIn.email'), { exact: true }).fill('unaffiliated@example.org');
  await page.getByLabel(t('signIn.password'), { exact: true }).focus();
  await page.keyboard.insertText(passwordOf('unaffiliated@example.org'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: t('tenant.checkAgain') })).toBeVisible();
  await expectSound(page);
});
