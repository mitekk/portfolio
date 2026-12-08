import { expect, test, type Page } from "@playwright/test";

/**
 * Exact counts, not `.first()`. Reading through `.first()` is what let two of every
 * SEO tag ship unnoticed: SeoHead's output was appended on top of the prerendered
 * copy on every client mount. This suite runs against the dev server, which has no
 * prerendered head to collide with, so one-ness here is the weaker half of the
 * guard — tests/prerender/head-dedupe.spec.ts is the half that sees the real build.
 */
async function assertBaseSeo(page: Page) {
  await page.waitForFunction(() => document.title.trim().length > 0);

  const title = await page.title();
  expect(title.trim().length).toBeGreaterThan(0);
  await expect(page.locator("head title")).toHaveCount(1);

  const descriptions = page.locator('meta[name="description"]');
  await expect(descriptions).toHaveCount(1);
  const description = await descriptions.getAttribute("content");
  expect(description?.trim().length ?? 0).toBeGreaterThan(0);

  const canonicals = page.locator('link[rel="canonical"]');
  await expect(canonicals).toHaveCount(1);
  const canonicalHref = await canonicals.getAttribute("href");
  expect(canonicalHref?.trim().length ?? 0).toBeGreaterThan(0);

  for (const property of ["og:title", "og:description", "og:url", "og:image"]) {
    const metas = page.locator(`meta[property="${property}"]`);
    await expect(metas).toHaveCount(1);
    const value = await metas.getAttribute("content");

    expect(value?.trim().length ?? 0).toBeGreaterThan(0);
  }
}

/**
 * Every theBuzz route emits a ProfilePage whose mainEntity references the single
 * `#person` node, plus a BreadcrumbList. Asserting the @id — not just a count —
 * is what catches a page minting its own competing Person entity.
 */
async function assertProfileSchema(page: Page, canonicalEnds: string) {
  const blocks = await page
    .locator('script[type="application/ld+json"]')
    .evaluateAll((nodes) =>
      nodes.map((n) => JSON.parse(n.textContent ?? "{}")),
    );

  // At least, not exactly: /theBuzz/toolbox adds a third block of its own.
  expect(blocks.length).toBeGreaterThanOrEqual(2);

  const profile = blocks.find((b) => b["@type"] === "ProfilePage");
  expect(profile).toBeTruthy();
  expect(profile.url).toContain(canonicalEnds);
  expect(profile.mainEntity["@id"]).toMatch(/#person$/);
  expect(profile.isPartOf["@id"]).toMatch(/#website$/);

  const breadcrumb = blocks.find((b) => b["@type"] === "BreadcrumbList");
  expect(breadcrumb).toBeTruthy();
  expect(breadcrumb.itemListElement).toHaveLength(2);
  expect(breadcrumb.itemListElement[0].name).toBe("Home");
  expect(breadcrumb.itemListElement[1].item).toContain(canonicalEnds);
}

test.describe("SEO metadata (desktop-large)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("home page has title/description/canonical/og + JSON-LD", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator(".intro-overlay")).toBeVisible({
      timeout: 30000,
    });

    await assertBaseSeo(page);

    await expect(
      page.locator('script[type="application/ld+json"]'),
    ).toHaveCount(2);
  });

  test("about page has title/description/canonical/og tags", async ({
    page,
  }) => {
    await page.goto("/theBuzz/about");
    await expect(page.getByRole("heading", { name: "About" })).toBeVisible({
      timeout: 30000,
    });

    await assertBaseSeo(page);
    await assertProfileSchema(page, "/theBuzz/about");
  });

  test("experience page has title/description/canonical/og tags", async ({
    page,
  }) => {
    await page.goto("/theBuzz/experience");
    await expect(page.getByRole("heading", { name: "Experience" })).toBeVisible(
      { timeout: 30000 },
    );

    await assertBaseSeo(page);
    await assertProfileSchema(page, "/theBuzz/experience");

    // The seven roles are derived from the rendered list, so a job added to the
    // page and not to the schema is impossible by construction - this guards the
    // derivation itself.
    const profile = await page
      .locator('script[type="application/ld+json"]')
      .evaluateAll((nodes) =>
        nodes
          .map((n) => JSON.parse(n.textContent ?? "{}"))
          .find((b) => b["@type"] === "ProfilePage"),
      );
    expect(profile.mainEntity.worksFor).toHaveLength(7);
    expect(profile.mainEntity.worksFor[0]).toMatchObject({
      "@type": "OrganizationRole",
      startDate: "2025",
      worksFor: { name: "LawPDF" },
    });
  });

  test("toolbox page has title/description/canonical/og tags", async ({
    page,
  }) => {
    await page.goto("/theBuzz/toolbox");
    await expect(page.getByRole("heading", { name: "Toolbox" })).toBeVisible({
      timeout: 30000,
    });

    await assertBaseSeo(page);
    await assertProfileSchema(page, "/theBuzz/toolbox");

    const list = await page
      .locator('script[type="application/ld+json"]')
      .evaluateAll((nodes) =>
        nodes
          .map((n) => JSON.parse(n.textContent ?? "{}"))
          .find((b) => b["@type"] === "ItemList"),
      );

    expect(list).toBeTruthy();
    expect(list["@id"]).toMatch(/#toolbox$/);
    // Tied to the page itself: the categories are what the visitor sees, so the
    // schema is read off the same `skills` array the headings render from.
    const headings = await page
      .getByRole("heading", { level: 2 })
      .allTextContents();
    expect(list.itemListElement.map((item) => item.name)).toEqual(headings);
    expect(list.numberOfItems).toBe(headings.length);

    const frontend = list.itemListElement[0];
    expect(frontend.position).toBe(1);
    expect(frontend.item.itemListElement).toContain("React");
    expect(frontend.item.numberOfItems).toBe(
      frontend.item.itemListElement.length,
    );
  });
});
