import { expect, test } from "@playwright/test";

/**
 * These cases assert on the raw bytes of the react-snap output in `dist/`, served by
 * `vite preview`. They deliberately use `request.get` rather than `page.goto`: once the
 * client bundle boots it replaces `#root`, and React takes the prerendered `<head>`
 * tags over (see src/seo/prerenderedHead.ts), so anything read off a rendered page
 * says nothing about what a crawler or a first paint actually receives.
 */
test.describe("prerendered home page", () => {
  test("ships crawlable markup: a title, a #root and both JSON-LD blocks", async ({
    request,
  }) => {
    const response = await request.get("/");
    expect(response.status()).toBe(200);

    const html = await response.text();

    const title = html.match(/<title>([^<]*)<\/title>/);
    expect(title?.[1]?.trim()).toBeTruthy();

    expect(html).toContain('id="root"');
    expect(html.match(/application\/ld\+json/g) ?? []).toHaveLength(2);
    expect(html.match(/<h1[\s>]/g) ?? []).toHaveLength(1);
  });

  // Prerendered, not mounted: a keyboard visitor who arrives before the bundle boots
  // still gets the skip link, and a crawler sees the landmark it points at.
  test("ships the skip link and its target in the raw HTML", async ({
    request,
  }) => {
    const html = await (await request.get("/")).text();

    expect(html).toContain('href="#main-content"');
    expect(html).toContain("Skip to main content");
    expect(html).toMatch(/<main[^>]+id="main-content"/);

    // Before <main>, or it is not a skip link.
    expect(html.indexOf('href="#main-content"')).toBeLessThan(
      html.indexOf("<main"),
    );
  });

  test("is small, because the decorative grid is not baked into it", async ({
    request,
  }) => {
    const html = await (await request.get("/")).text();

    expect(html).not.toContain('data-grid="decorative"');
    expect(Buffer.byteLength(html, "utf8")).toBeLessThan(20_000);
  });
});

// Trailing slashes are load-bearing: `vite preview` answers `/theBuzz/about` with the SPA
// fallback (the home page) and only serves `dist/theBuzz/about/index.html` for
// `/theBuzz/about/`. nginx resolves either via `try_files $uri $uri/index.html`, so this
// is a quirk of the preview server, not of production — but without the slash these cases
// assert against the wrong file. Each one pins the title it expects for that reason.
const PRERENDERED_ROUTES = [
  // Titles are compared as they appear in the raw HTML, so `&` is `&amp;`.
  { path: "/", title: /Senior Full-Stack Developer &amp; Team Lead/ },
  { path: "/cv/", title: /CV|Resume|Mitya Kurs/ },
  { path: "/theBuzz/about/", title: /About Mitya Kurs/ },
  { path: "/theBuzz/experience/", title: /Experience/ },
  { path: "/theBuzz/toolbox/", title: /Toolbox/ },
  { path: "/404.html", title: /404/ },
];

for (const route of PRERENDERED_ROUTES) {
  test(`${route.path} ships its own page and no decorative grid`, async ({
    request,
  }) => {
    const response = await request.get(route.path);
    expect(response.status()).toBe(200);

    const html = await response.text();
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toMatch(route.title);
    expect(html).not.toContain('data-grid="decorative"');

    // Every stylesheet in <head> blocks the first paint. Per-chunk CSS splitting
    // produced five of them on `/`, four of which were under a kilobyte — all
    // round trips, no bytes saved. The whole site's CSS is ~6.5KB gzipped, so one
    // file is the right number.
    const stylesheets = html.match(/<link[^>]+rel="stylesheet"/g) ?? [];
    expect(
      stylesheets.length,
      `${route.path}: ${stylesheets.length} render-blocking stylesheets`,
    ).toBeLessThanOrEqual(1);
  });
}
