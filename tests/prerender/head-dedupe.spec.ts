import { expect, test, type Page } from "@playwright/test";

/**
 * The regression test for the duplicate-head bug.
 *
 * src/main.tsx mounts with `createRoot`, and under React 19 react-helmet-async
 * renders <title>/<meta>/<link> as ordinary elements for React to hoist. React's
 * "claim the existing head tag" path is the hydration path, so a plain client
 * mount used to append its own copy on top of every prerendered one — two titles,
 * two canonicals, two of every og: and twitter: meta.
 *
 * tests/content/seo.spec.ts could not catch this: it runs against the dev server,
 * which has no prerendered head to collide with, and it reads every tag through
 * `.first()`. This runs against the real build in `dist/` and counts.
 *
 * Trailing slashes are load-bearing — see the note in prerendered-html.spec.ts:
 * `vite preview` only serves the route's own file when the path ends in `/`.
 */
const ROUTES = ["/", "/cv/", "/theBuzz/about/"];

// Exactly the set src/seo/prerenderedHead.ts removes, spelled out independently
// so a selector edited to cover less still fails here.
const SINGLETON_SELECTORS = [
  "head title",
  'head meta[name="description"]',
  'head meta[name="robots"]',
  'head link[rel="canonical"]',
  'head meta[property="og:type"]',
  'head meta[property="og:site_name"]',
  'head meta[property="og:locale"]',
  'head meta[property="og:title"]',
  'head meta[property="og:description"]',
  'head meta[property="og:url"]',
  'head meta[property="og:image"]',
  'head meta[property="og:image:width"]',
  'head meta[property="og:image:height"]',
  'head meta[property="og:image:type"]',
  'head meta[property="og:image:alt"]',
  'head meta[name="twitter:card"]',
  'head meta[name="twitter:title"]',
  'head meta[name="twitter:description"]',
  'head meta[name="twitter:image"]',
  'head meta[name="twitter:image:alt"]',
];

// React has mounted once it owns #root: react-snap's prerendered markup carries the
// decorative grid, and the mounted app re-creates it at the real viewport size.
async function waitForHydration(page: Page) {
  await page.waitForFunction(
    () => !!document.querySelector('[data-grid="decorative"]'),
    undefined,
    { timeout: 30000 },
  );
}

for (const path of ROUTES) {
  test(`${path} has exactly one of each SEO head tag after hydration`, async ({
    page,
  }) => {
    await page.goto(path);
    await waitForHydration(page);

    const counts = await page.evaluate(
      (selectors) =>
        Object.fromEntries(
          selectors.map((s) => [s, document.querySelectorAll(s).length]),
        ),
      SINGLETON_SELECTORS,
    );

    const wrong = Object.entries(counts).filter(([, n]) => n !== 1);
    expect(
      wrong,
      `${path}: tags not present exactly once — ${JSON.stringify(wrong)}`,
    ).toEqual([]);
  });
}

test("/ has exactly one avatar preload link after hydration", async ({
  page,
}) => {
  await page.goto("/");
  await waitForHydration(page);

  // introPage's second <Helmet> emits this one, so it doubled along with the rest.
  await expect(
    page.locator('head link[rel="preload"][as="image"]'),
  ).toHaveCount(1);
});

test("the static tags index.html owns survive the dedupe", async ({ page }) => {
  await page.goto("/");
  await waitForHydration(page);

  const counts = await page.evaluate(() => ({
    icons: document.querySelectorAll('head link[rel="icon"]').length,
    appleTouch: document.querySelectorAll('head link[rel="apple-touch-icon"]')
      .length,
    manifest: document.querySelectorAll('head link[rel="manifest"]').length,
    themeColor: document.querySelectorAll('head meta[name="theme-color"]')
      .length,
    viewport: document.querySelectorAll('head meta[name="viewport"]').length,
    preconnect: document.querySelectorAll('head link[rel="preconnect"]').length,
    stylesheet: document.querySelectorAll('head link[rel="stylesheet"]').length,
  }));

  expect(counts.icons).toBe(3);
  expect(counts.appleTouch).toBe(1);
  expect(counts.manifest).toBe(1);
  expect(counts.themeColor).toBe(2);
  expect(counts.viewport).toBe(1);
  expect(counts.preconnect).toBe(1);
  expect(counts.stylesheet).toBe(1);
});
