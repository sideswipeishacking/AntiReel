/**
 * Navigation policy for the in-app WebView.
 *
 * Pure functions only (no React Native imports) so test.js can run this file under Node.
 * Every navigation the WebView attempts goes through decideNavigation(); nothing is opened
 * outside the app unless the user explicitly taps "Open in Safari" / "Open in browser" in the prompt.
 */

/**
 * Start page (and the toolbar's Home): the home feed's Following list, accounts you follow, newest
 * first. For you is one tap away, the arrow at its top. Instagram serves its mobile layout to phone
 * WebViews.
 */
export const HOME_URL = 'https://www.instagram.com/?variant=following';

/** Hosts that serve the Reels feed. Keep in sync with REEL_HOSTS in chrome-extension/content.js. */
const REEL_HOSTS = ['instagram.com', 'www.instagram.com', 'm.instagram.com'];

/** First path segments that are Instagram pages, not usernames. Keep in sync with content.js. */
const RESERVED_SEGMENTS = ['accounts', 'direct', 'explore', 'p', 'stories', 'tv'];

/** Instagram's link shim: links to other websites go through l.instagram.com/?u=<target>. */
const LINK_SHIM_HOST = 'l.instagram.com';

/** Schemes a sub-frame (embedded players, sign-in helpers) may load. */
const SUBFRAME_SCHEMES = ['https:', 'http:', 'about:', 'blob:', 'data:'];

export type BlockReason = 'external-site' | 'unsupported-scheme' | 'invalid-url';

export type NavigationDecision =
  | { action: 'allow' }
  | { action: 'redirect'; target: string; reason: 'reels' | 'https' | 'link-shim' }
  | { action: 'block'; reason: BlockReason; url: string; host: string | null; notify: boolean };

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** instagram.com and any *.instagram.com (www, m, help, accountscenter, the l. link shim). */
export function isInstagramHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'instagram.com' || host.endsWith('.instagram.com');
}

/** True for http(s) URLs on an Instagram host. */
export function isInstagramUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const parsed = parse(url);
  return !!parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') && isInstagramHost(parsed.hostname);
}

/**
 * Where a Reels URL should go instead, or null if it may load as it is.
 * TypeScript twin of classifyReelUrl(url, base, { app: true }) in chrome-extension/content.js; test.js
 * runs both against the same cases (and the extension's rules.json against the extension's column).
 *   /reels, /reels/, /reels/audio/..., /reels/<x>/<more>  -> https://<host>/
 *   /reels/<id>/                                          -> null: Instagram's full-screen player,
 *                                                            which the injected blocker locks to that reel
 *   /reel/<id>/, /<user>/reel/<id>/                       -> https://<host>/reels/<id>/
 *   /<user>/reels/                                        -> https://<host>/<user>/
 * The extension sends /reels/<id>/ and /reel/<id>/ to the post page /p/<id>/ instead (on the desktop
 * site the player is the Reels feed itself).
 */
export function getReelRedirect(url: string): string | null {
  const parsed = parse(url);
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return null;
  const host = parsed.hostname.toLowerCase();
  if (!REEL_HOSTS.includes(host)) return null;
  const origin = `https://${host}`;
  const path = parsed.pathname;

  if (/^\/reels\/?$/.test(path) || /^\/reels\/(?:audio(?:\/.*)?|[^/]+\/.+)$/.test(path)) return `${origin}/`;
  if (/^\/reels\/([A-Za-z0-9_-]+)\/?$/.test(path)) return null;
  const bare = /^\/reel\/([A-Za-z0-9_-]+)\/?$/.exec(path);
  if (bare) return `${origin}/reels/${bare[1]}/`;
  const byAuthor = /^\/([A-Za-z0-9._]+)\/reel\/([A-Za-z0-9_-]+)\/?$/.exec(path);
  if (byAuthor && !RESERVED_SEGMENTS.includes(byAuthor[1])) return `${origin}/reels/${byAuthor[2]}/`;
  const profile = /^\/([A-Za-z0-9._]+)\/reels\/?$/.exec(path);
  if (profile && !RESERVED_SEGMENTS.includes(profile[1])) return `${origin}/${profile[1]}/`;
  return null;
}

/**
 * The real target of an Instagram link-shim URL (l.instagram.com/?u=<target>), or null.
 * Only http(s) targets are returned.
 */
export function unwrapLinkShim(url: string): string | null {
  const parsed = parse(url);
  if (!parsed || parsed.hostname.toLowerCase() !== LINK_SHIM_HOST) return null;
  const target = parsed.searchParams.get('u');
  if (!target) return null;
  const inner = parse(target);
  if (!inner || (inner.protocol !== 'https:' && inner.protocol !== 'http:')) return null;
  return inner.href;
}

/** Schemes that only carry content the page itself made (no site, no app). */
const PAGE_CONTENT_SCHEMES = ['about:', 'blob:', 'data:'];

/**
 * Decides what to do with a navigation request from the WebView.
 * Top-frame navigations: Instagram hosts are allowed (Reels routes redirected, http upgraded, link-shim
 * URLs unwrapped); everything else is blocked and the user is told. Sub-frames may load web content but
 * never app-launching schemes; the blocker script is main-frame only, so nothing is injected into them.
 *
 * `isTopFrame` is undefined when the platform doesn't say which frame navigates: react-native-webview
 * on Android leaves it out (its type claims a boolean). Android asks only about main-frame loads and
 * about sub-frame loads with non-http(s) schemes, so an unknown frame is treated as the top frame,
 * except that page-made content (about:, blob:, data:) is let through without a prompt.
 */
export function decideNavigation(url: string, isTopFrame: boolean | undefined): NavigationDecision {
  if (url === 'about:blank' || url === 'about:srcdoc') return { action: 'allow' };
  const frame = isTopFrame === undefined ? 'unknown' : isTopFrame ? 'top' : 'sub';

  const parsed = parse(url);
  if (!parsed) return { action: 'block', reason: 'invalid-url', url, host: null, notify: frame !== 'sub' };
  const scheme = parsed.protocol.toLowerCase();

  if (frame === 'sub') {
    return SUBFRAME_SCHEMES.includes(scheme)
      ? { action: 'allow' }
      : { action: 'block', reason: 'unsupported-scheme', url, host: null, notify: false };
  }
  if (frame === 'unknown' && PAGE_CONTENT_SCHEMES.includes(scheme)) return { action: 'allow' };

  if (scheme !== 'https:' && scheme !== 'http:') {
    return { action: 'block', reason: 'unsupported-scheme', url, host: null, notify: true };
  }

  const host = parsed.hostname.toLowerCase();
  if (host === LINK_SHIM_HOST) {
    const target = unwrapLinkShim(url);
    if (!target) return { action: 'block', reason: 'invalid-url', url, host: null, notify: true };
    const inner = parse(target);
    if (inner && isInstagramHost(inner.hostname)) {
      return { action: 'redirect', target: decideNavigationTarget(target), reason: 'link-shim' };
    }
    return { action: 'block', reason: 'external-site', url: target, host: inner ? inner.hostname.toLowerCase() : null, notify: true };
  }
  if (isInstagramHost(host)) {
    const reels = getReelRedirect(url);
    if (reels) return { action: 'redirect', target: reels, reason: 'reels' };
    if (scheme === 'http:') {
      // App Transport Security stays on; upgrade instead of loading plain HTTP.
      return { action: 'redirect', target: `https:${url.slice(url.indexOf(':') + 1)}`, reason: 'https' };
    }
    return { action: 'allow' };
  }

  return { action: 'block', reason: 'external-site', url, host, notify: true };
}

/** An Instagram URL from inside the link shim, with Reels routes and http already resolved. */
function decideNavigationTarget(url: string): string {
  const reels = getReelRedirect(url);
  if (reels) return reels;
  return url.startsWith('http:') ? `https:${url.slice(5)}` : url;
}

/**
 * Turns what the user typed or pasted into a URL to try ("instagram.com/reels/x" -> "https://...").
 * Returns null for empty input. The result still goes through decideNavigation().
 */
export function normalizeUserUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  return /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
}

/**
 * JavaScript that sends the current Instagram page to `target`. The snippet re-checks the host
 * itself, so it does nothing if the page turned out not to be Instagram.
 */
export function buildNavigationScript(target: string): string {
  const literal = JSON.stringify(target)
    .split(String.fromCharCode(0x2028)).join('\\u2028')
    .split(String.fromCharCode(0x2029)).join('\\u2029');
  return (
    '(function () {' +
    ' var h = String(location.hostname).toLowerCase();' +
    " if (h === 'instagram.com' || /\\.instagram\\.com$/.test(h)) { location.assign(" + literal + '); }' +
    ' })(); true;'
  );
}
