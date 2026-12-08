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

/**
 * Watch for the prerendered <title> being removed.
 *
 * Without this the suite can pass vacuously: the prerendered head already holds
 * exactly one of every tag, so a check that ran before the mount would be
 * asserting on react-snap's output and would have called the original bug a pass.
 * The removal happens only inside mount(), so seeing it is proof the dedupe ran.
 *
 * Must be armed before navigation — hence addInitScript. It observes `document`
 * rather than `document.documentElement` or `document.head`: neither exists yet at
 * document-start, and observing a null target throws, which would leave the counter
 * undefined and look exactly like "the dedupe never ran".
 */
async function watchHeadRemovals(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __titleRemovals: number };
    w.__titleRemovals = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.removedNodes)) {
          if ((node as Element).tagName === "TITLE") w.__titleRemovals += 1;
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

/**
 * React has committed its first render.
 *
 * `__reactFiber$` on a child of #root, not `__reactContainer$` on #root itself:
 * the container marker is attached by createRoot before anything is rendered, so
 * waiting on it would let a check run inside the gap between the removal and
 * React's own tags — and read a count of 1 that means "nothing here yet".
 *
 * Deliberately independent of the dedupe: this has to hold on the unfixed code too,
 * or the suite would fail there by timing out rather than by counting two titles.
 * Route-independent for the same reason — waiting for the decorative grid works on
 * the grid routes but hangs on /cv/, which renders none.
 */
async function waitForHydration(page: Page) {
  await page.waitForFunction(
    () => {
      const root = document.getElementById("root");
      if (!root) return false;
      return Array.from(root.children).some((child) =>
        Object.keys(child).some((key) => key.startsWith("__reactFiber")),
      );
    },
    undefined,
    { timeout: 30000 },
  );
}

/**
 * Auto-retrying, because removal and React's re-render are two steps: between them
 * a tag is legitimately absent. A genuinely doubled tag stays at 2 and still fails.
 */
async function expectAllSingletons(page: Page, label: string) {
  await expect
    .poll(
      async () => {
        const counts = await page.evaluate(
          (selectors) =>
            Object.fromEntries(
              selectors.map((s) => [s, document.querySelectorAll(s).length]),
            ),
          SINGLETON_SELECTORS,
        );
        return Object.entries(counts).filter(([, n]) => n !== 1);
      },
      {
        timeout: 15000,
        message: `${label}: SEO head tags not present exactly once`,
      },
    )
    .toEqual([]);
}

for (const path of ROUTES) {
  test(`${path} has exactly one of each SEO head tag after hydration`, async ({
    page,
  }) => {
    await watchHeadRemovals(page);
    await page.goto(path);
    await waitForHydration(page);

    await expectAllSingletons(page, path);

    // The mechanism, not just the outcome: a count of 1 reached by never having
    // mounted would be the original bug passing as a fix.
    const removals = await page.evaluate(
      () => (window as unknown as { __titleRemovals: number }).__titleRemovals,
    );
    expect(
      removals,
      `${path}: the prerendered <title> was never removed, so the dedupe did not run`,
    ).toBeGreaterThan(0);
  });
}

test("/ has exactly one avatar preload link after hydration", async ({
  page,
}) => {
  await watchHeadRemovals(page);
  await page.goto("/");
  await waitForHydration(page);

  // introPage's second <Helmet> emits this one, so it doubled along with the rest.
  await expect(
    page.locator('head link[rel="preload"][as="image"]'),
  ).toHaveCount(1);
});

/**
 * Arms a `securitypolicyviolation` listener, so the navigation case below also
 * stands in as the suite's only CSP coverage of *interaction*.
 *
 * tests/prerender/csp.spec.ts only ever calls `goto`, and every flow-driven spec
 * lives in the `chromium` project against the dev server, where Vite injects no
 * CSP meta at all. Without this, a violation reachable only by clicking would
 * ship green — and "one wrong directive is a blank production page" is the whole
 * reason the policy is delivered as a meta tag CI can see.
 */
async function watchCspViolations(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      w.__cspViolations.push(
        `${event.violatedDirective} blocked ${event.blockedURI}`,
      );
    });
  });
}

const readCspViolations = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ??
      [],
  );

/**
 * The prerendered copies are removed once, at mount. Every later route change is
 * React swapping its own tags — so this is the case that would catch tags
 * accumulating per navigation rather than per page load, which the goto-based
 * cases above cannot see.
 */
test("client-side navigation does not accumulate head tags", async ({
  page,
}) => {
  await watchHeadRemovals(page);
  await watchCspViolations(page);
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });

  await page.goto("/theBuzz/about/");
  await waitForHydration(page);

  await expectAllSingletons(page, "/theBuzz/about/ (mounted)");
  const firstTitle = await page.title();

  await page.getByRole("link", { name: "experience" }).click();
  await expect(page).toHaveURL(/\/theBuzz\/experience$/);
  await expectAllSingletons(page, "after navigating to experience");
  // Proves the swap really happened, so the count of 1 is not a stale tag.
  expect(await page.title()).not.toBe(firstTitle);

  await page.getByRole("link", { name: "toolbox" }).click();
  await expect(page).toHaveURL(/\/theBuzz\/toolbox$/);
  await expectAllSingletons(page, "after navigating to toolbox");

  // Toolbox renders the tiling chunk and a third JSON-LD block, so it is the
  // route most likely to trip a directive that page-load-only coverage misses.
  expect(
    await readCspViolations(page),
    "CSP violations during client-side navigation",
  ).toEqual([]);
  expect(consoleErrors, "console errors during client-side navigation").toEqual(
    [],
  );
});

test("the static tags index.html owns survive the dedupe", async ({ page }) => {
  await watchHeadRemovals(page);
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
