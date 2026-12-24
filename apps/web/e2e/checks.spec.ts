/** The checks of this suite, each shown to be red on a deliberate violation. */
import { expect, expectSound, soundnessProblems, tabTo, test, watch } from './support.ts';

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
