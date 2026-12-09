const { run } = require("react-snap");
const { execSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const DIST = path.join(__dirname, "..", "dist");
const INDEX_MAX_BYTES = 20000;
// No route's prerendered HTML is anywhere near this once the grids are gone (the largest,
// /theBuzz/toolbox, is ~76KB of real content; with its waves grid baked in it is ~168KB). A baked grid puts a route into the hundreds
// of KB, so this catches one grid losing the `data-grid` contract while the other keeps it
// — which the total-removals guard below cannot see.
const ROUTE_MAX_BYTES = 120000;

function findChrome() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ];

  for (const path of candidates) {
    try {
      execSync(`test -x "${path}"`, { stdio: "ignore" });
      return path;
    } catch (_) {}
  }

  return undefined;
}

const puppeteerExecutablePath = findChrome();

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(full);
    return entry.isFile() && entry.name.endsWith(".html") ? [full] : [];
  });
}

const CSP_META_SELECTOR = 'meta[http-equiv="Content-Security-Policy" i]';

/**
 * Everything the policy allows that is not an inline-script hash.
 *
 * `frame-ancestors` and `report-to` are not honoured in a meta tag, so they are
 * absent by necessity; X-Frame-Options from nginx-security-headers.conf covers
 * framing instead.
 *
 * `style-src 'unsafe-inline'`: react-snap bakes `style=` attributes into the
 * prerendered markup and React sets inline styles of its own, so this one cannot
 * be tightened without rewriting both. Splitting it into `style-src-elem 'self'`
 * plus `style-src-attr 'unsafe-inline'` was measured and rejected: the baked
 * attributes are load-bearing (the layout container's max-width, the skip link's
 * clip-rect hidden state, the scroll-to-top button's fixed position), and Safari
 * only fully supports style-src-elem from 26.2, so older versions would fall back
 * to style-src and block them.
 *
 * `default-src 'none'`, not `'self'`: default-src is the fallback for every fetch
 * directive this policy does not name, so `'self'` quietly permits media-src,
 * worker-src, child-src and prefetch-src. `'none'` refuses them, which is correct
 * — there is no <audio>, <video>, Worker or service worker in src/.
 *
 * `manifest-src 'self'` is the price of that: it falls back to default-src too,
 * and index.html links /site.webmanifest, so a bare `default-src 'none'` blocks
 * the manifest. verifyCsp() asserts the pairing, because the failure is invisible
 * on a normal page load.
 *
 * `object-src`/`frame-src 'none'` are free: there is no <iframe>, <object> or
 * <embed> anywhere in src/, and /cv opens the PDF as a top-level navigation.
 * Fonts are self-hosted through @fontsource/poppins, so `font-src 'self'`.
 *
 * The googletagmanager/google-analytics entries are what GA4 needs: gtag.js is
 * fetched from googletagmanager (script-src), and it beacons to the analytics and
 * doubleclick hosts (connect-src, img-src).
 *
 * Two standing constraints this policy creates, both outside the repo:
 *
 * 1. Cloudflare features that rewrite HTML or inject scripts must stay OFF for
 *    this zone, or be allowlisted here. Rocket Loader is the dangerous one — it
 *    rewrites every <script> tag, which invalidates every hash below at once and
 *    blanks the site. Bot Fight Mode / JavaScript Detections inject an inline
 *    script whose body carries a per-request ray id, so no hash can ever cover
 *    it. Mirage and Polish rewrite <img> and may add a loader.
 *
 *    Web Analytics is the one that is ON (auto_install), and it is why
 *    static.cloudflareinsights.com is in SCRIPT_SRC_HOSTS and
 *    cloudflareinsights.com is in connect-src: the edge injects its beacon into
 *    every response, and the first CSP shipped without those hosts blocked it on
 *    every route in production.
 *
 *    None of this is visible to CI — the injection happens at the edge, so
 *    `vite preview` and the container never see it. A CSP change wants a browser
 *    pass against the deployed site, not just a green suite.
 *
 * 2. `frame-src 'none'` assumes GA4 never needs a frame. If Google Signals or
 *    Google Ads linking is switched on for the measurement ID, gtag.js creates a
 *    cross-domain sync <iframe> to td.doubleclick.net, which this blocks — and
 *    tests/prerender/csp.spec.ts will fail for a reason that lives in the GA
 *    admin console, not in this repo.
 */
const CSP_DIRECTIVES = [
  "default-src 'none'",
  // script-src is completed per file with that route's inline hashes.
  "style-src 'self' 'unsafe-inline'",
  "manifest-src 'self'",
  "img-src 'self' data: https://www.googletagmanager.com https://*.google-analytics.com https://*.g.doubleclick.net",
  "connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://*.g.doubleclick.net https://cloudflareinsights.com",
  "font-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

const SCRIPT_SRC_HOSTS = [
  "'self'",
  "https://www.googletagmanager.com",
  // Cloudflare Web Analytics, injected at the edge by auto_install.
  "https://static.cloudflareinsights.com",
];

const sha256 = (text) =>
  `'sha256-${crypto.createHash("sha256").update(text, "utf8").digest("base64")}'`;

/**
 * The hashes of a document's parser-inserted inline scripts, in document order:
 * the theme bootstrap from index.html, plus that route's JSON-LD blocks.
 *
 * Only parser-inserted inline scripts are hash-checked, which is why React's
 * client-side JSON-LD (created through the DOM, not the parser) needs no entry.
 */
function inlineScriptHashes(document) {
  return Array.from(document.querySelectorAll("script:not([src])")).map(
    (script) => sha256(script.textContent),
  );
}

/**
 * Deliver the CSP as a <meta http-equiv>, not an nginx header.
 *
 * Nothing in CI can see nginx headers — Lighthouse and the Playwright
 * `prerendered` project both run against `vite preview` — so a header-only CSP
 * would ship untested, and a single wrong directive is a blank production page.
 * In the meta tag it is exercised by the `best-practices: minScore 1` Lighthouse
 * gate and by tests/prerender/csp.spec.ts.
 *
 * Runs before stripDecorativeGrids so that function's INDEX_MAX_BYTES and
 * ROUTE_MAX_BYTES guards measure the bytes actually shipped.
 */
function injectCsp() {
  for (const file of htmlFiles(DIST)) {
    const dom = new JSDOM(fs.readFileSync(file, "utf8"));
    const { document } = dom.window;

    const hashes = inlineScriptHashes(document);
    if (hashes.length === 0) {
      throw new Error(
        `${file}: found no inline <script> to hash — the theme bootstrap in ` +
          "index.html is the one script every route carries, so its absence means " +
          "the policy below would block it",
      );
    }

    const policy = [
      CSP_DIRECTIVES[0],
      `script-src ${[...SCRIPT_SRC_HOSTS, ...hashes].join(" ")}`,
      ...CSP_DIRECTIVES.slice(1),
    ].join("; ");

    document.querySelectorAll(CSP_META_SELECTOR).forEach((el) => el.remove());

    const meta = document.createElement("meta");
    meta.setAttribute("http-equiv", "Content-Security-Policy");
    meta.setAttribute("content", policy);

    // Immediately AFTER <meta charset>, and before everything else.
    //
    // A meta CSP governs only what follows it, so it has to precede every script,
    // link and style — but it must NOT precede the charset declaration. HTML's
    // encoding prescan only reads the first 1024 bytes, and this policy is ~750
    // bytes of them; inserting it first pushed the charset declaration to byte 868
    // on the longest route, leaving ~156 bytes of headroom. Each further
    // inline-script hash costs 54 bytes and each allowlisted host 25-40, so a
    // couple of additions would have pushed charset out of the window, and the
    // document would be decoded as windows-1252 — mojibake in the <title> and
    // og:description em dashes, which begin at byte ~1743 and so are never seen by
    // the prescan. Keeping charset first makes the policy's length irrelevant.
    //
    // Safe, because <meta charset> neither executes nor fetches anything: the
    // icons, manifest and theme bootstrap all still follow the policy.
    const charsetMeta = document.head.querySelector("meta[charset]");
    if (charsetMeta) {
      charsetMeta.after(meta);
    } else {
      document.head.insertBefore(meta, document.head.firstChild);
    }

    fs.writeFileSync(file, dom.serialize());

    console.log(
      `prerender: injected CSP into ${file} (${hashes.length} inline script hash(es))`,
    );
  }
}

/**
 * Re-read every emitted file and check the policy against the bytes on disk.
 *
 * Runs LAST in the chain, after stripDecorativeGrids has re-parsed and
 * re-serialized five of the seven files through JSDOM. Verifying inside
 * injectCsp would only prove what injectCsp itself wrote, and the deploy path
 * is `Dockerfile` -> `npm run build` with no Playwright anywhere in it — so if
 * a later pass ever mangles a script's bytes, this is the only thing between
 * that and a production page whose theme bootstrap is blocked by its own CSP.
 */
// The encoding prescan reads only the first 1024 bytes. Fail well short of that:
// the margin has to absorb a few more hashes or hosts without anyone re-measuring.
const CHARSET_PRESCAN_LIMIT = 1024;
const CHARSET_SAFE_LIMIT = 512;

function verifyCsp() {
  for (const file of htmlFiles(DIST)) {
    const html = fs.readFileSync(file, "utf8");
    const document = new JSDOM(html).window.document;

    const meta = document.querySelector(CSP_META_SELECTOR);
    if (!meta) {
      throw new Error(`${file}: has no Content-Security-Policy meta tag`);
    }

    // A meta CSP governs only what follows it, so nothing that executes or
    // fetches may precede it. <meta charset> is the one permitted exception, and
    // it has to come first — see the comment at the insertion point.
    const head = [...document.head.children];
    const cspIndex = head.indexOf(meta);
    const offenders = head
      .slice(0, cspIndex)
      .filter((el) => !el.hasAttribute("charset"));
    if (offenders.length > 0) {
      throw new Error(
        `${file}: ${offenders.length} element(s) precede the CSP meta tag and are ` +
          `outside the policy: ${offenders.map((el) => el.outerHTML.slice(0, 60)).join(", ")}`,
      );
    }

    // The policy is ~750 bytes and sits in <head>, so it is the one thing likely
    // to push the charset declaration out of the prescan window. Past that, the
    // page is decoded as windows-1252 and every non-ASCII character in the title
    // and share text turns to mojibake — silently, and invisibly to Lighthouse on
    // the routes it does not score.
    const charsetEnd = html.indexOf(">", html.indexOf("charset")) + 1;
    const charsetBytes = Buffer.byteLength(html.slice(0, charsetEnd), "utf8");
    if (charsetEnd === 0 || charsetBytes > CHARSET_SAFE_LIMIT) {
      throw new Error(
        `${file}: the charset declaration ends at byte ${charsetBytes}, past the ` +
          `${CHARSET_SAFE_LIMIT}-byte budget (hard limit ${CHARSET_PRESCAN_LIMIT}: ` +
          "the browser stops prescanning there and falls back to windows-1252)",
      );
    }

    const content = meta.getAttribute("content");
    if (!content.includes("script-src ")) {
      throw new Error(`${file}: CSP meta tag carries no script-src`);
    }

    /**
     * The one directive `default-src 'none'` breaks that no page-load test can
     * see. Chrome fetches the manifest lazily and off the critical path, so a
     * blocked /site.webmanifest raises no console error, fails no assertion and
     * costs the site its PWA metadata in silence. Asserted here, where the HTML
     * and the policy are both in hand.
     */
    if (
      content.includes("default-src 'none'") &&
      document.querySelector('link[rel~="manifest"]') &&
      !content.includes("manifest-src ")
    ) {
      throw new Error(
        `${file}: links a web manifest, but the policy pairs default-src 'none' ` +
          "with no manifest-src — the manifest would be blocked silently",
      );
    }

    const missing = inlineScriptHashes(document).filter(
      (hash) => !content.includes(hash),
    );
    if (missing.length > 0) {
      throw new Error(
        `${file}: ${missing.length} inline script(s) are not covered by the ` +
          `policy's hashes (${missing.join(", ")}) — they would be blocked`,
      );
    }

    console.log(`prerender: verified CSP for ${file}`);
  }
}

/**
 * react-snap bakes the decorative grids at its own 480x850 viewport, so they are the
 * wrong tile size for essentially every real visitor and are thrown away the moment
 * React mounts — while accounting for most of the prerendered bytes. Strip them, keeping
 * the text, headings, nav, `<h1>` and JSON-LD that crawlers and first paint need.
 *
 * `el.remove()`, not `textContent = ""`: the waves container paints
 * `--color-surface` and carries `animate-fadein`, so an emptied-but-present container
 * would still fade a mis-sized block in.
 */
function stripDecorativeGrids() {
  let removed = 0;

  for (const file of htmlFiles(DIST)) {
    const html = fs.readFileSync(file, "utf8");
    if (!html.includes('data-grid="decorative"')) continue;

    const dom = new JSDOM(html);
    const { document } = dom.window;
    const grids = document.querySelectorAll('[data-grid="decorative"]');
    grids.forEach((el) => el.remove());
    removed += grids.length;

    const title = document.querySelector("title");
    if (!title || !title.textContent.trim()) {
      throw new Error(`${file}: lost its <title> while stripping grids`);
    }
    if (!document.getElementById("root")) {
      throw new Error(`${file}: lost its #root while stripping grids`);
    }

    fs.writeFileSync(file, dom.serialize());
    console.log(`prerender: stripped ${grids.length} grid(s) from ${file}`);
  }

  // A total, not a per-file count: /404.html legitimately has none. Zero overall means
  // the `data-grid="decorative"` contract in the grid components has been broken, which
  // would otherwise fail silently and ship a 363KB index.html again.
  if (removed === 0) {
    throw new Error(
      'prerender: found no [data-grid="decorative"] elements to strip — has the ' +
        "attribute been removed from tetrominoes.grid.tsx / waves.grid.tsx?",
    );
  }

  const indexBytes = fs.statSync(path.join(DIST, "index.html")).size;
  if (indexBytes >= INDEX_MAX_BYTES) {
    throw new Error(
      `prerender: dist/index.html is ${indexBytes} bytes, expected under ${INDEX_MAX_BYTES}`,
    );
  }

  // Every emitted route, not just the home page: dropping the attribute from
  // waves.grid.tsx alone leaves index.html small and the total above non-zero, so this
  // is the only guard that sees it.
  for (const file of htmlFiles(DIST)) {
    const bytes = fs.statSync(file).size;
    if (bytes >= ROUTE_MAX_BYTES) {
      throw new Error(
        `prerender: ${file} is ${bytes} bytes, expected under ${ROUTE_MAX_BYTES} — ` +
          "a decorative grid is probably still baked into it",
      );
    }
  }
}

run({
  source: "dist",
  // Keep in step with the routes in src/routes.tsx — see the comment there. nginx serves
  // only what this list emits and 404s the rest.
  include: [
    "/",
    "/cv",
    "/theBuzz/about",
    "/theBuzz/experience",
    "/theBuzz/toolbox",
  ],
  waitFor: 2000,
  puppeteerArgs: ["--no-sandbox", "--disable-setuid-sandbox"],
  ...(puppeteerExecutablePath ? { puppeteerExecutablePath } : {}),
})
  .then(injectCsp)
  .then(stripDecorativeGrids)
  // Last: it checks the bytes that actually ship, after every pass above.
  .then(verifyCsp)
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
