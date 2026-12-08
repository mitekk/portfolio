import { render } from "@testing-library/react";
import { createElement } from "react";
import { Helmet, HelmetProvider } from "react-helmet-async";
import { SeoHead } from "../components/seo/seoHead";
import {
  personStructuredData,
  routeSeo,
  websiteStructuredData,
} from "./config";
import {
  PRERENDERED_HEAD_SELECTOR,
  removePrerenderedHeadTags,
} from "./prerenderedHead";

/**
 * Mirrors what `/` actually mounts: SeoHead plus the separate avatar-preload
 * <Helmet> in introPage. Under React 19 react-helmet-async renders these as
 * ordinary elements and React hoists them into <head>, which is the behaviour
 * the selector has to keep up with.
 */
const renderHomeHead = () =>
  render(
    createElement(
      HelmetProvider,
      null,
      createElement(SeoHead, {
        meta: routeSeo.home,
        jsonLd: [personStructuredData, websiteStructuredData],
      }),
      createElement(
        Helmet,
        null,
        createElement("link", {
          rel: "preload",
          as: "image",
          href: "/assets/avatar.webp",
          imageSrcSet: "/assets/avatar.webp 1x",
          imageSizes: "112px",
        }),
      ),
    ),
  );

describe("PRERENDERED_HEAD_SELECTOR", () => {
  beforeEach(() => {
    document.head.replaceChildren();
  });

  // The drift guard: a tag added to SeoHead but not to the selector would be
  // appended by React on top of its prerendered twin and never removed, which is
  // exactly the duplication this module exists to prevent.
  test("matches every head tag React hoists for the home route", () => {
    renderHomeHead();

    const hoisted = Array.from(document.head.children);
    expect(hoisted.length).toBeGreaterThan(0);

    const uncovered = hoisted
      .filter((el) => !el.matches(PRERENDERED_HEAD_SELECTOR))
      .map((el) => el.outerHTML);
    expect(uncovered).toEqual([]);
  });

  // Guards the test above against passing vacuously: if React stopped hoisting,
  // `uncovered` would be empty for the wrong reason.
  test("the hoisted set really contains the SEO tags", () => {
    renderHomeHead();

    expect(document.head.querySelector("title")?.textContent).toBe(
      routeSeo.home.title,
    );
    expect(
      document.head.querySelector('meta[property="og:image"]'),
    ).not.toBeNull();
    expect(document.head.querySelector('link[rel="canonical"]')).not.toBeNull();
    expect(
      document.head.querySelector('link[rel="preload"][as="image"]'),
    ).not.toBeNull();
  });

  // JSON-LD is deliberately outside the selector: react-snap bakes it inside
  // #root, which React replaces wholesale on mount, so it is never doubled.
  test("leaves JSON-LD alone, because React does not hoist it", () => {
    renderHomeHead();

    expect(
      document.head.querySelector('script[type="application/ld+json"]'),
    ).toBeNull();
  });
});

describe("removePrerenderedHeadTags", () => {
  // The tags index.html owns, which must survive: without them the page loses its
  // icons, its manifest, its theme colours and its pre-React theme bootstrap.
  const STATIC_HEAD = `
    <meta charset="UTF-8" />
    <link rel="icon" href="/favicon.png" sizes="48x48" type="image/png" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <meta name="theme-color" content="#f3f1e9" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#27272a" media="(prefers-color-scheme: dark)" />
    <link rel="preconnect" href="https://www.googletagmanager.com" />
    <link rel="dns-prefetch" href="https://www.googletagmanager.com" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <script>window.__themeBootstrapRan = true;</script>
    <link rel="stylesheet" href="/assets/style.css" />
    <link rel="modulepreload" href="/assets/index.js" />
  `;

  const PRERENDERED_SEO = `
    <title>Mitya Kurs | Senior Full-Stack Developer</title>
    <meta name="description" content="prerendered description" />
    <meta name="robots" content="index,follow" />
    <meta property="og:title" content="prerendered og title" />
    <meta property="og:image" content="https://profile.mitya.dev/og-image.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:image" content="https://profile.mitya.dev/og-image.png" />
    <link rel="canonical" href="https://profile.mitya.dev/" />
    <link rel="preload" as="image" href="/assets/avatar.webp" />
  `;

  beforeEach(() => {
    document.head.innerHTML = STATIC_HEAD + PRERENDERED_SEO;
  });

  test("removes every prerendered SEO tag", () => {
    removePrerenderedHeadTags();

    expect(document.querySelectorAll(PRERENDERED_HEAD_SELECTOR)).toHaveLength(
      0,
    );
    expect(document.head.querySelector("title")).toBeNull();
    expect(document.head.querySelector('meta[name="description"]')).toBeNull();
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
    expect(
      document.head.querySelector('link[rel="preload"][as="image"]'),
    ).toBeNull();
  });

  /**
   * Pins the reason `removePrerenderedHeadTags` queries `document` rather than
   * `document.head`. jsdom's selector engine drops every match for an
   * element-scoped query that contains a prefix match, so a "tidying" change to
   * `document.head.querySelectorAll(...)` removes nothing here while still
   * working in a browser — a silent revert of the whole fix.
   */
  test("removes the prefix-matched og: and twitter: tags", () => {
    expect(
      document.head.querySelectorAll('meta[property^="og:"]').length,
    ).toBeGreaterThan(0);
    expect(
      document.head.querySelectorAll('meta[name^="twitter:"]').length,
    ).toBeGreaterThan(0);

    removePrerenderedHeadTags();

    expect(
      document.head.querySelectorAll('meta[property^="og:"]'),
    ).toHaveLength(0);
    expect(
      document.head.querySelectorAll('meta[name^="twitter:"]'),
    ).toHaveLength(0);
  });

  test("keeps the static tags index.html owns", () => {
    const before = document.head.querySelectorAll("*").length;

    removePrerenderedHeadTags();

    expect(document.head.querySelector('meta[charset="UTF-8"]')).not.toBeNull();
    expect(document.head.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
    expect(
      document.head.querySelector('link[rel="apple-touch-icon"]'),
    ).not.toBeNull();
    expect(document.head.querySelector('link[rel="manifest"]')).not.toBeNull();
    expect(
      document.head.querySelectorAll('meta[name="theme-color"]'),
    ).toHaveLength(2);
    expect(
      document.head.querySelector('link[rel="preconnect"]'),
    ).not.toBeNull();
    expect(
      document.head.querySelector('link[rel="dns-prefetch"]'),
    ).not.toBeNull();
    expect(document.head.querySelector('meta[name="viewport"]')).not.toBeNull();
    expect(document.head.querySelector("script")).not.toBeNull();
    expect(
      document.head.querySelector('link[rel="stylesheet"]'),
    ).not.toBeNull();
    expect(
      document.head.querySelector('link[rel="modulepreload"]'),
    ).not.toBeNull();

    expect(document.head.querySelectorAll("*").length).toBeLessThan(before);
  });

  // The stylesheet and modulepreload links Vite injects are also rel/as pairs, so
  // a selector written as a bare `link[as=...]` would take the module preloads with it.
  test("does not touch modulepreload links that carry as=script", () => {
    document.head.innerHTML = `
      <link rel="modulepreload" href="/assets/introPage.js" as="script" />
      <link rel="preload" as="image" href="/assets/avatar.webp" />
    `;

    removePrerenderedHeadTags();

    expect(
      document.head.querySelector('link[rel="modulepreload"]'),
    ).not.toBeNull();
    expect(
      document.head.querySelector('link[rel="preload"][as="image"]'),
    ).toBeNull();
  });
});
