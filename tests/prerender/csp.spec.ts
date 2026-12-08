import { expect, test, type Page } from "@playwright/test";

/**
 * The CSP ships as a <meta http-equiv> injected by scripts/prerender.cjs, with a
 * SHA-256 hash per inline script. These cases are the reason that choice is safe:
 * nothing in CI can see nginx headers, so a header-only policy would ship
 * untested and one wrong directive is a blank production page. Here a wrong
 * directive is a failed test.
 *
 * Trailing slashes are load-bearing — see the note in prerendered-html.spec.ts.
 */
const ROUTES = [
  "/",
  "/cv/",
  "/theBuzz/about/",
  "/theBuzz/experience/",
  "/theBuzz/toolbox/",
  "/404.html",
];

type Collected = {
  violations: string[];
  consoleErrors: string[];
  pageErrors: string[];
};

function collect(page: Page): Collected {
  const collected: Collected = {
    violations: [],
    consoleErrors: [],
    pageErrors: [],
  };

  // The event fires in the page for every blocked resource, which is the signal
  // that survives even when a console message is throttled or deduplicated.
  page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${event.violatedDirective} blocked ${event.blockedURI}`,
      );
    });
  });

  page.on("console", (message) => {
    if (message.type() === "error")
      collected.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    collected.pageErrors.push(error.message);
  });

  return collected;
}

async function readViolations(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ??
      [],
  );
}

for (const path of ROUTES) {
  test(`${path} declares a CSP and loads without violating it`, async ({
    page,
  }) => {
    const collected = collect(page);

    await page.goto(path);

    const meta = page.locator(
      'head meta[http-equiv="Content-Security-Policy"]',
    );
    await expect(meta).toHaveCount(1);

    const policy = (await meta.getAttribute("content")) ?? "";
    expect(policy).toContain("script-src ");
    expect(policy).toContain("'sha256-");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'none'");

    // Let the app boot and settle, so React's own render is inside the window.
    await page.waitForLoadState("networkidle");

    const violations = await readViolations(page);
    expect(violations, `${path}: CSP violations`).toEqual([]);
    expect(collected.pageErrors, `${path}: page errors`).toEqual([]);
    expect(collected.consoleErrors, `${path}: console errors`).toEqual([]);
  });
}

/**
 * The policy's whole risk is the third-party it allows. GA is lazy: gtag.js is only
 * fetched after a real interaction (or a 4.5s fallback), so a test that merely
 * loads the page never exercises script-src's googletagmanager entry at all.
 */
test("GA loads under the policy once the visitor interacts", async ({
  page,
}) => {
  const collected = collect(page);

  const gtagRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("googletagmanager.com")) {
      gtagRequests.push(request.url());
    }
  });

  await page.goto("/theBuzz/about/");
  await page.waitForLoadState("networkidle");

  await page.keyboard.press("Tab");
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.up();

  await expect
    .poll(() => gtagRequests.length, { timeout: 15000 })
    .toBeGreaterThan(0);

  // The script must actually run, not merely be requested: gtag is what GA4 needs.
  await expect
    .poll(() => page.evaluate(() => typeof window.gtag), { timeout: 15000 })
    .toBe("function");

  const violations = await readViolations(page);
  expect(violations, "CSP violations after GA loaded").toEqual([]);
  expect(collected.pageErrors, "page errors after GA loaded").toEqual([]);
});
