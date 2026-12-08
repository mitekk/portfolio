/**
 * The prerendered <head> tags that React will re-create for itself.
 *
 * react-snap bakes SeoHead's output into every route's HTML, which is the whole
 * point — a crawler and the first paint both need it before any JS runs. But
 * `src/main.tsx` mounts with `createRoot`, not `hydrateRoot`, and under React 19
 * react-helmet-async stops patching the DOM itself: it renders <title>, <meta>
 * and <link> as ordinary elements and leaves React to hoist them. React's
 * "claim the existing head tag" path is the *hydration* path, so a plain client
 * mount appends instead — one prerendered tag plus one React tag, for every tag.
 *
 * `hydrateRoot` is not the alternative: scripts/prerender.cjs deliberately strips
 * the decorative grids from the emitted HTML, so the markup is intentionally not
 * what React renders. The prerendered head tags have simply done their job by the
 * time React boots, so React should take the head over cleanly.
 *
 * The selector enumerates rather than clearing the head because index.html owns
 * static tags of its own — icons, manifest, both theme-colors, viewport,
 * preconnect/dns-prefetch, the theme bootstrap script — plus Vite's stylesheet
 * and modulepreload links. Those must survive.
 *
 * Covers exactly what SeoHead emits plus the avatar preload from the second
 * <Helmet> in introPage. src/seo/prerenderedHead.test.ts fails if that drifts.
 */
export const PRERENDERED_HEAD_SELECTOR = [
  "head > title",
  'head > meta[name="description"]',
  'head > meta[name="robots"]',
  'head > meta[property^="og:"]',
  'head > meta[name^="twitter:"]',
  'head > link[rel="canonical"]',
  'head > link[rel="preload"][as="image"]',
].join(", ");

/**
 * Drop the prerendered copies so React's own are the only ones left.
 *
 * Call this immediately before `createRoot(...).render(...)`: React re-creates
 * the full set in its first commit, so removing first leaves a sub-frame gap,
 * while removing afterwards would match React's new tags too.
 */
export const removePrerenderedHeadTags = (): void => {
  // `document`, not `document.head`: the `head > ` prefix already scopes this, and
  // an element-scoped query is the one thing that breaks. jsdom's selector engine
  // returns zero matches for a prefix match (`[property^="og:"]`) when the query
  // is rooted at an element, and one such selector zeroes the entire list — so
  // `document.head.querySelectorAll(...)` removes nothing under vitest while
  // working fine in a browser. Rooting at the document behaves the same in both.
  document
    .querySelectorAll(PRERENDERED_HEAD_SELECTOR)
    .forEach((el) => el.remove());
};
