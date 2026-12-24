/**
 * Sign-in, tenant choice and switch, language and sign-out with the keyboard alone, in both
 * languages, at 360 and 1280 pixels.
 */
import { CATALOGUES, createTranslator, LOCALES } from '../src/i18n/index.ts';
import {
  expect,
  expectSound,
  expectVisibleFocus,
  operate,
  passwordInMarkup,
  passwordOf,
  tabTo,
  test,
} from './support.ts';

const EMAIL = 'shared@example.org';
const FIRST = 'Acme Demo Hizmetleri';
const SECOND = 'Borea Demo Danışmanlık';

for (const locale of LOCALES) {
  for (const width of [360, 1280]) {
    test.describe(`${locale}, ${String(width)} px`, () => {
      test.use({ viewport: { width, height: 800 } });

      test('by keyboard alone', async ({ page }) => {
        const { t } = createTranslator(locale);
        const heading = (name: string) => page.getByRole('heading', { level: 1, name });
        const button = (name: string) => page.getByRole('button', { name, exact: true });

        await page.goto('/');
        await expect(page).toHaveURL('/sign-in');
        // The default of the installation is Turkish; the choice is made with the keyboard.
        if (locale !== 'tr') await operate(page, button(CATALOGUES.tr['language.en']), 'Space');
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(button(t(`language.${locale}`))).toHaveAttribute('aria-pressed', 'true');
        await expect(page).toHaveTitle(t('signIn.title'));
        await expectSound(page);

        const email = page.getByLabel(t('signIn.email'), { exact: true });
        const summary = page.locator('main .notice-error');
        const password = page.getByLabel(t('signIn.password'), { exact: true });
        await tabTo(page, email);
        await expectVisibleFocus(page);
        // Enter with nothing typed: the summary says what is missing and takes the focus.
        await page.keyboard.press('Enter');
        await expect(summary).toBeFocused();
        await expect(summary).toContainText(t('signIn.passwordMissing'));
        await expectSound(page);

        await tabTo(page, email);
        await page.keyboard.type(EMAIL);
        await tabTo(page, password);
        await page.keyboard.type('not-the-password');
        // Hidden and shown, the typed text is in the field and nowhere in the markup. Done with a
        // made-up password: nothing asserts on the field while it holds a real one.
        expect(await passwordInMarkup(page)).toBe(false);
        await operate(page, button(t('signIn.showPasswordLabel')), 'Space');
        await expect(password).toHaveAttribute('type', 'text');
        // The name says what the next press does, as the visible word does.
        await expect(button(t('signIn.hidePasswordLabel'))).toBeFocused();
        expect(await passwordInMarkup(page)).toBe(false);
        await page.keyboard.press('Space');
        await expect(password).toHaveAttribute('type', 'password');
        await operate(page, button(t('signIn.submit')));
        await expect(summary).toContainText(t('signIn.failed'));
        await expect(summary).toBeFocused();
        await expect(password).toHaveValue('');
        await expect(email).toHaveValue(EMAIL);

        await tabTo(page, password);
        await page.keyboard.insertText(passwordOf(EMAIL));
        await operate(page, button(t('signIn.submit')));

        // Two memberships and none chosen.
        await expect(page).toHaveURL('/select-tenant');
        await expect(heading(t('tenant.title'))).toBeFocused();
        await expectSound(page);
        await operate(page, page.getByRole('button', { name: FIRST }));
        await expect(page).toHaveURL('/');
        await expect(heading(t('home.title'))).toBeFocused();
        await expectVisibleFocus(page);
        await expect(page.getByRole('definition').first()).toHaveText(FIRST);
        await expect(page).toHaveTitle(t('home.title'));
        await expectSound(page);

        // From the top of a freshly loaded page: the skip link comes first and leads to the content.
        await page.reload();
        await expect(page.getByRole('definition').first()).toHaveText(FIRST);
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: t('common.skipToContent') })).toBeFocused();
        await expect(page.getByRole('link', { name: t('common.skipToContent') })).toBeInViewport();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('main')).toBeFocused();

        await page.reload();
        await operate(page, page.getByRole('link', { name: t('shell.switchWorkspaceLabel') }));
        await expect(heading(t('tenant.title'))).toBeFocused();
        await expect(page.getByRole('button', { name: FIRST })).toContainText(t('tenant.current'));
        await operate(page, page.getByRole('button', { name: SECOND }));
        await expect(heading(t('home.title'))).toBeFocused();
        await expect(page.getByRole('definition').first()).toHaveText(SECOND);
        await expect(page.getByRole('banner')).toContainText(SECOND);
        await expect(page.getByRole('banner')).not.toContainText(FIRST);

        // The other language and back.
        const other = locale === 'tr' ? 'en' : 'tr';
        await operate(page, button(t(`language.${other}`)), 'Space');
        await expect(page.locator('html')).toHaveAttribute('lang', other);
        await expect(heading(CATALOGUES[other]['home.title'])).toBeVisible();
        await expectSound(page);
        await operate(page, button(t(`language.${locale}`)), 'Space');
        await expect(page.locator('html')).toHaveAttribute('lang', locale);

        // The user menu: Escape gives the focus back, the way out is inside.
        const account = page.getByRole('button', {
          name: createTranslator(locale).t('shell.account', { name: 'Sami Ortakçı' }),
        });
        await operate(page, account);
        await expect(account).toHaveAttribute('aria-expanded', 'true');
        await expectSound(page);
        await page.keyboard.press('Escape');
        await expect(account).toBeFocused();
        await expect(account).toHaveAttribute('aria-expanded', 'false');
        await page.keyboard.press('Enter');
        await operate(page, button(t('common.signOut')));
        await expect(page).toHaveURL('/sign-in');
        await expect(heading(t('signIn.title'))).toBeFocused();

        // Nothing about the person or the tenant stays in the browser's storage.
        const kept = await page.evaluate(() => ({
          local: Object.keys(localStorage),
          session: Object.keys(sessionStorage),
        }));
        expect(kept).toEqual({ local: ['aibos.locale'], session: [] });
      });
    });
  }
}
