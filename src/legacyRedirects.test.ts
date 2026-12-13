import nginxConf from "../nginx.conf?raw";
import prerender from "../scripts/prerender.cjs?raw";

/**
 * Addresses earlier versions of the site answered with 200, which Google still has
 * on file. Since nginx stopped falling back to the SPA shell (`=404`), each one
 * answers 404 unless a redirect in nginx.conf sends it to a page that exists.
 *
 * - /portfolio and /portfolio/theBuzz/*: the routes before the site moved to the
 *   domain root.
 * - /not-supported: the small-screen page, removed when the layout went responsive.
 */
const LEGACY_REDIRECTS: Record<string, string> = {
  "/portfolio": "/",
  "/portfolio/": "/",
  "/portfolio/theBuzz": "/theBuzz/about",
  "/portfolio/theBuzz/": "/theBuzz/about",
  "/portfolio/theBuzz/about": "/theBuzz/about",
  "/portfolio/theBuzz/toolbox": "/theBuzz/toolbox",
  "/portfolio/theBuzz/experience": "/theBuzz/experience",
  "/portfolio/theBuzz/experience/": "/theBuzz/experience",
  "/not-supported": "/",
  "/not-supported/": "/",
};

/** The routes prerender.cjs emits, which are the only pages nginx serves. */
const prerenderedRoutes = [
  ...(prerender.match(/include:\s*\[([^\]]*)\]/)?.[1] ?? "").matchAll(
    /"([^"]+)"/g,
  ),
].map((m) => m[1]);

/**
 * Every `location ~ <regex> { return 301 <target>; }` in nginx.conf, in file
 * order. nginx checks regex locations in that order and uses the first match,
 * ahead of the plain `location /` prefix.
 */
const redirects = [
  ...nginxConf.matchAll(/location ~ (\S+) \{\s*return 301 (\S+);\s*\}/g),
].map(([, pattern, target]) => ({ pattern: new RegExp(pattern), target }));

/** Where nginx would send `path`, or undefined if no redirect matches it. */
function redirectFor(path: string): string | undefined {
  for (const { pattern, target } of redirects) {
    const match = pattern.exec(path);
    if (match) {
      return target.replace(
        /\$(\d)/g,
        (_: string, n: string) => match[Number(n)],
      );
    }
  }
  return undefined;
}

describe("legacy addresses", () => {
  it("finds the prerendered route list", () => {
    expect(prerenderedRoutes).toContain("/theBuzz/about");
  });

  it.each(Object.entries(LEGACY_REDIRECTS))(
    "%s redirects to %s",
    (from, to) => {
      expect(redirectFor(from)).toBe(to);
    },
  );

  it.each(Object.values(LEGACY_REDIRECTS))(
    "redirect target %s is a page nginx serves",
    (to) => {
      expect(prerenderedRoutes).toContain(to);
    },
  );

  it.each(prerenderedRoutes)("current page %s is not redirected", (route) => {
    expect(redirectFor(route)).toBeUndefined();
  });
});
