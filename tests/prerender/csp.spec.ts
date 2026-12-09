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

async function collect(page: Page): Promise<Collected> {
  const collected: Collected = {
    violations: [],
    consoleErrors: [],
    pageErrors: [],
  };

  // The event fires in the page for every blocked resource, which is the signal
  // that survives even when a console message is throttled or deduplicated.
  // Awaited, not fire-and-forget: Chromium's bootstrap-script update round-trips
  // to the browser, so an un-awaited call can lose the race with page.goto() and
  // leave the listener absent for the very document under test.
  await page.addInitScript(() => {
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
  const found = await page.evaluate(
    () => (window as unknown as { __cspViolations?: string[] }).__cspViolations,
  );
  // `?? []` here would be the bug this helper exists to prevent: an absent array
  // means the init script never ran, and reporting that as "no violations" is how
  // a CSP test passes on the failure it was written to catch.
  if (!Array.isArray(found)) {
    throw new Error(
      "the securitypolicyviolation listener was never installed, so this page " +
        "proves nothing about the policy",
    );
  }
  return found;
}

for (const path of ROUTES) {
  test(`${path} declares a CSP and loads without violating it`, async ({
    page,
  }) => {
    const collected = await collect(page);

    await page.goto(path);

    const meta = page.locator(
      'head meta[http-equiv="Content-Security-Policy"]',
    );
    await expect(meta).toHaveCount(1);

    const policy = (await meta.getAttribute("content")) ?? "";
    expect(policy).toContain("script-src ");
    expect(policy).toContain("'sha256-");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'none'");

    /**
     * default-src is the fallback for every fetch directive the policy does not
     * name — media-src, worker-src, child-src, prefetch-src. 'self' silently
     * allows all of them; 'none' denies them, so a resource type nobody thought
     * about is refused rather than permitted.
     *
     * manifest-src is the catch: it falls back to default-src too, and
     * index.html links /site.webmanifest. Under a bare default-src 'none' the
     * manifest is blocked, which costs the site its PWA metadata and shows up
     * nowhere a page-load test would notice. These two assertions belong
     * together — the second is the price of the first.
     */
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("manifest-src 'self'");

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
  const collected = await collect(page);

  // A script-src block happens before the network request, so the request event
  // firing at all is itself evidence the policy allowed googletagmanager.
  const gtagRequests: string[] = [];
  const gtagStatuses: number[] = [];
  // connect-src is only exercised once gtag.js beacons to google-analytics.com.
  // Nothing else in the suite covers that host list.
  const collectStatuses: number[] = [];
  /**
   * Separating "this machine has no internet" from "the policy blocked it" takes
   * care, because both surface as `requestfailed`. Measured in Chrome 153: a
   * script-src block reports `errorText: "csp"` (and the request event still
   * fires, so a request count proves nothing), while a dead network reports
   * `net::ERR_NAME_NOT_RESOLVED` and friends. Only the latter may skip — see
   * CONNECTIVITY_ERRORS. Anything else, `csp` included, must reach the
   * assertions.
   */
  const requestFailures: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("googletagmanager.com")) {
      gtagRequests.push(request.url());
    }
  });
  page.on("requestfailed", (request) => {
    if (
      request.url().includes("googletagmanager.com") ||
      request.url().includes("google-analytics.com")
    ) {
      requestFailures.push(request.failure()?.errorText ?? "unknown");
    }
  });
  page.on("response", (response) => {
    if (response.url().includes("googletagmanager.com/gtag/js")) {
      gtagStatuses.push(response.status());
    }
    if (response.url().includes("/g/collect")) {
      collectStatuses.push(response.status());
    }
  });

  await page.goto("/theBuzz/about/");
  await page.waitForLoadState("networkidle");

  await page.keyboard.press("Tab");
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.up();

  // GA must at least have been attempted, or nothing below means anything.
  await expect
    .poll(() => gtagRequests.length, {
      timeout: 15000,
      message: "gtag.js was never even requested",
    })
    .toBeGreaterThan(0);

  /**
   * The policy gate, and it runs unconditionally — before any skip.
   *
   * This is the assertion that fails when script-src or connect-src is wrong.
   * It must come first because a CSP block also raises `requestfailed`, so a
   * skip evaluated earlier would quietly swallow exactly what we are testing.
   */
  expect(await readViolations(page), "CSP violations while loading GA").toEqual(
    [],
  );

  // Only now may connectivity excuse the rest. Nothing here can mask a policy
  // error, because the policy has already been asserted clean above.
  const CONNECTIVITY_ERRORS =
    /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_|ERR_TIMED_OUT|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_/;
  const offline = requestFailures.filter((e) => CONNECTIVITY_ERRORS.test(e));
  test.skip(
    offline.length > 0,
    `cannot reach Google from this machine: ${offline[0]}`,
  );

  await expect
    .poll(() => gtagStatuses, {
      timeout: 15000,
      message: `gtag.js never returned 200 (failures: ${requestFailures.join(", ") || "none"})`,
    })
    .toContain(200);

  /**
   * `typeof window.gtag === "function"` would NOT prove this: initAnalytics
   * installs a dataLayer-pushing stub under that name at module evaluation,
   * before gtag.js is requested, so the check held even if the script were
   * blocked, 404ing or unreachable. `google_tag_manager` is created by the real
   * script and by nothing else.
   */
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            typeof (window as unknown as { google_tag_manager?: unknown })
              .google_tag_manager,
        ),
      { timeout: 15000, message: "gtag.js did not execute" },
    )
    .toBe("object");

  // The beacon's own 2xx/3xx is the proof connect-src permits the analytics host.
  await expect
    .poll(() => collectStatuses.filter((s) => s >= 200 && s < 400).length, {
      timeout: 15000,
      message: "no successful /g/collect beacon — check connect-src",
    })
    .toBeGreaterThan(0);

  const violations = await readViolations(page);
  expect(violations, "CSP violations after GA loaded").toEqual([]);
  expect(collected.pageErrors, "page errors after GA loaded").toEqual([]);
});
