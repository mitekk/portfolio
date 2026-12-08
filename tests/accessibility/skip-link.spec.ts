import { expect, test } from "@playwright/test";

const viewports = [
  { label: "desktop-large", width: 1440, height: 900 },
  { label: "desktop-small", width: 1280, height: 720 },
];

// Both the animated entry route and a plain content route: the skip link lives in
// MainLayout, which is the only persistent shell, so it must not depend on either.
const routes = ["/", "/theBuzz/about"];

for (const viewport of viewports) {
  test.describe(`skip link (${viewport.label})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const path of routes) {
      test(`${path}: the first Tab reaches it and Enter moves focus to <main>`, async ({
        page,
      }) => {
        await page.goto(path);
        await expect(page.locator("main#main-content")).toBeAttached({
          timeout: 30000,
        });

        // Nothing precedes #root in the body, so this must be the very first stop.
        await page.keyboard.press("Tab");

        const link = page.locator("a.skip-link");
        await expect(link).toBeFocused();
        // Hidden by a clip rect until focused — and visible the moment it is, or a
        // sighted keyboard user cannot tell where focus went.
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute("href", "#main-content");

        await page.keyboard.press("Enter");

        await expect(page.locator("main#main-content")).toBeFocused();
      });

      test(`${path}: it is clipped away when not focused`, async ({ page }) => {
        await page.goto(path);
        await expect(page.locator("main#main-content")).toBeAttached({
          timeout: 30000,
        });

        // Present and focusable, but occupying no layout a sighted visitor can see.
        const box = await page.locator("a.skip-link").boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeLessThanOrEqual(2);
        expect(box!.height).toBeLessThanOrEqual(2);
      });
    }
  });
}
