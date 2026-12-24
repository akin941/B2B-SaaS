/** The checks of this suite, each shown to be red on a deliberate violation. */
import {
  expect,
  expectSound,
  headerProblems,
  passwordInMarkup,
  soundnessProblems,
  tabTo,
  test,
  watch,
} from './support.ts';

const PAGE = '<!doctype html><title>x</title><main><h1>x</h1><button>One</button></main>';

test('a sound page passes', async ({ page }) => {
  await page.setContent(PAGE);
  await expectSound(page);
  await tabTo(page, page.getByRole('button'));
});

test('sideways scrolling, a second heading and a control without a name are found', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.setContent(`${PAGE}<h1>y</h1><button></button><div style="width:500px">w</div>`);
  const found = await soundnessProblems(page);
  expect(found).toHaveLength(3);
  expect(found.join('\n')).toMatch(/scrolls sideways by \d+px\n2 of h1\nno name: <button>/);
});

test('a covered brand and a squeezed tenant name are found in a header', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.setContent(`<header style="position:relative;height:40px">
    <span class="brand-name" style="position:absolute;left:0;width:100px">Product</span>
    <span class="language" style="position:absolute;left:60px;width:80px">Language</span>
    <span class="workspace-name" title="x" style="position:absolute;left:200px;width:20px;
      overflow:hidden;white-space:nowrap">A long tenant name</span></header>`);
  expect(await headerProblems(page)).toEqual([
    '.brand-name overlaps .language',
    'the tenant name shows 20px',
  ]);
});

test('a password that is written into the markup is found', async ({ page }) => {
  await page.setContent('<input type="password" autocomplete="current-password">');
  await page.locator('input').fill('made-up');
  expect(await passwordInMarkup(page)).toBe(false);
  // As React does with a field it controls.
  await page.locator('input').evaluate((field) => {
    field.setAttribute('value', 'made-up');
  });
  expect(await passwordInMarkup(page)).toBe(true);
});

test('a control that Tab cannot reach fails', async ({ page }) => {
  await page.setContent('<button tabindex="-1">Never</button><button>Other</button>');
  await expect(tabTo(page, page.getByRole('button', { name: 'Never' }))).rejects.toThrow(
    'not reachable with Tab',
  );
});

test('a request to another host and an error in the page are seen', async ({ browser }) => {
  const context = await browser.newContext();
  // Answered here: nothing leaves the machine.
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
  const { foreign, errors } = watch(context, 'http://app.test');
  const page = await context.newPage();
  await page.goto('http://app.test/');
  expect(foreign).toEqual([]);
  await page.setContent(`${PAGE}<img src="http://elsewhere.test/pixel" alt="x" />`);
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('broken on purpose');
    });
  });
  await expect.poll(() => errors).toEqual(['broken on purpose']);
  await expect.poll(() => foreign).toEqual(['http://elsewhere.test']);
  await context.close();
});
