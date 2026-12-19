#!/usr/bin/env node
/**
 * AntiReel test suite. Run from the repository root:  node test.js
 * (needs `npm install` in mobile-app/ first, for the TypeScript compiler and Expo's URL polyfill).
 *
 * Covers:
 *  - Reels URL redirect logic, checked against ONE table of cases in all three implementations:
 *      chrome-extension/rules.json (DNR), chrome-extension/content.js, mobile-app/src/navigationPolicy.ts
 *    The app policy runs twice: with Node's URL and with whatwg-url-minimum (Expo's on-device URL).
 *  - The app's navigation policy (allowed Instagram hosts, the link shim, blocked external sites and
 *    app schemes).
 *  - The injected blocker's browser runtime in a simulated window (redirects on load, SPA history
 *    changes including Instagram's stale Reels address, the Navigation API, popstate and link clicks;
 *    host guard).
 *  - Static validation of manifest.json, rules.json, app.json, eas.json, package versions, icons.
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test } = require('node:test');
const vm = require('node:vm');

const ROOT = __dirname;
const EXT_DIR = path.join(ROOT, 'chrome-extension');
const APP_DIR = path.join(ROOT, 'mobile-app');
const APP_MODULES = path.join(APP_DIR, 'node_modules');

const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
// Normalized to LF so the source checks also pass in Windows checkouts (git core.autocrlf=true).
const readText = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n');

const core = require('./chrome-extension/content.js');
const appBlocker = require('./scripts/build-app-blocker.js');
const manifest = readJson('chrome-extension/manifest.json');
const rules = readJson('chrome-extension/rules.json');

// ------------------------------------------------------------------------------------------------
// Implementations under test
// ------------------------------------------------------------------------------------------------

function requireAppModule(name) {
  const resolved = path.join(APP_MODULES, name);
  if (!fs.existsSync(resolved)) {
    throw new Error(`mobile-app/node_modules/${name} is missing. Run "npm install" in mobile-app/ first.`);
  }
  return require(resolved);
}

/** Compiles a pure TypeScript file of the app with the app's TypeScript and binds it to a URL class. */
function loadAppTsModule(relative, URLImpl) {
  const ts = requireAppModule('typescript');
  const source = readText(relative);
  const { outputText, diagnostics } = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  assert.equal(diagnostics.length, 0, `${relative} should transpile without diagnostics`);
  const module = { exports: {} };
  new Function('exports', 'module', 'URL', outputText)(module.exports, module, URLImpl);
  return module.exports;
}

/** mobile-app/src/navigationPolicy.ts bound to a URL class. */
function loadNavigationPolicy(URLImpl) {
  return loadAppTsModule('mobile-app/src/navigationPolicy.ts', URLImpl);
}

const policyNode = loadNavigationPolicy(URL);
const policyExpo = loadNavigationPolicy(requireAppModule('whatwg-url-minimum').URL);
const POLICIES = [
  ['Node URL', policyNode],
  ['Expo URL polyfill (whatwg-url-minimum)', policyExpo],
];

/**
 * Applies rules.json the way Chrome's declarativeNetRequest would to a main-frame request URL:
 * the matching rule with the highest priority wins; an "allow" rule means no redirect.
 * Two matching rules with the same top priority would be ambiguous, so that fails the test.
 */
function applyDnrRules(url) {
  const matches = [];
  for (const rule of rules) {
    const flags = rule.condition.isUrlFilterCaseSensitive ? '' : 'i';
    const match = new RegExp(rule.condition.regexFilter, flags).exec(url);
    if (match) matches.push({ rule, match });
  }
  if (!matches.length) return null;
  const top = Math.max(...matches.map((m) => m.rule.priority));
  const winners = matches.filter((m) => m.rule.priority === top);
  assert.equal(winners.length, 1, `rules ${winners.map((m) => m.rule.id).join(', ')} tie for ${url}`);
  const { rule, match } = winners[0];
  if (rule.action.type === 'allow') return null;
  return rule.action.redirect.regexSubstitution.replace(/\\(\d)/g, (_, n) => match[Number(n)] ?? '');
}

// ------------------------------------------------------------------------------------------------
// Shared cases: [input URL, expected redirect target or null (unchanged), the app's target if different]
// The extension (rules.json, content.js) sends a reel to its post page. The app (content.js with
// { app: true }, navigationPolicy.ts) opens it in Instagram's full-screen player /reels/<id>/, which
// its blocker locks to that one reel, so /reels/<id>/ itself may load there.
// ------------------------------------------------------------------------------------------------

const REEL_CASES = [
  // The Reels feed (tab) goes to the home feed.
  ['https://www.instagram.com/reels/', 'https://www.instagram.com/'],
  ['https://www.instagram.com/reels', 'https://www.instagram.com/'],
  ['https://www.instagram.com/reels/?utm_source=ig_web', 'https://www.instagram.com/'],
  ['https://instagram.com/reels/', 'https://instagram.com/'],
  ['https://m.instagram.com/reels/#top', 'https://m.instagram.com/'],
  ['http://www.instagram.com/reels/', 'https://www.instagram.com/'],
  // The Reels feed opened at one reel goes to that reel's post page (one reel, nothing to scroll on to).
  ['https://www.instagram.com/reels/C1a2B3c4D5e/', 'https://www.instagram.com/p/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/reels/C1a2B3c4D5e', 'https://www.instagram.com/p/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/reels/C1a2B3c4D5e/?igsh=MTc4MmM1YmI2Ng==', 'https://www.instagram.com/p/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/reels/Ab-_9xYz012/#comments', 'https://www.instagram.com/p/Ab-_9xYz012/', null],
  ['http://instagram.com/reels/C1a2B3c4D5e/', 'https://instagram.com/p/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/reels/reels/', 'https://www.instagram.com/p/reels/', null],
  // /reel/<id>/ too: the desktop site answers it with a redirect into the Reels feed.
  ['https://www.instagram.com/reel/C1a2B3c4D5e/', 'https://www.instagram.com/p/C1a2B3c4D5e/', 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
  ['https://www.instagram.com/reel/C1a2B3c4D5e', 'https://www.instagram.com/p/C1a2B3c4D5e/', 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
  ['https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=abc', 'https://www.instagram.com/p/C1a2B3c4D5e/', 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
  ['https://m.instagram.com/reel/C1a2B3c4D5e/', 'https://m.instagram.com/p/C1a2B3c4D5e/', 'https://m.instagram.com/reels/C1a2B3c4D5e/'],
  ['https://www.instagram.com/reel/reels/', 'https://www.instagram.com/p/reels/', 'https://www.instagram.com/reels/reels/'],
  // Other pages under /reels/ (the audio page lists more reels) go to the home feed.
  ['https://www.instagram.com/reels/audio/1234567890/', 'https://www.instagram.com/'],
  ['https://www.instagram.com/reels/audio/', 'https://www.instagram.com/'],
  ['https://www.instagram.com/reels/audio', 'https://www.instagram.com/'],
  ['https://www.instagram.com/reels/C1a2B3c4D5e/comments/', 'https://www.instagram.com/'],
  // A profile's Reels tab goes to the profile.
  ['https://www.instagram.com/some.user_1/reels/', 'https://www.instagram.com/some.user_1/'],
  ['https://www.instagram.com/SomeUser/reels', 'https://www.instagram.com/SomeUser/'],
  ['https://m.instagram.com/some.user_1/reels/?hl=de', 'https://m.instagram.com/some.user_1/'],
  // A reel under its author (a profile's grid, the date of a post in the feed): the extension leaves
  // it (one reel on its post page), the app opens it full screen.
  ['https://www.instagram.com/some.user_1/reel/C1a2B3c4D5e/?igsh=x', null, 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
  ['http://m.instagram.com/Some.User/reel/Ab-_9xYz012', null, 'https://m.instagram.com/reels/Ab-_9xYz012/'],
  ['https://www.instagram.com/stories/reel/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/explore/reel/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/some.user_1/reel/C1a2B3c4D5e/comments/', null],
  // Untouched: posts, stories, profiles, Explore, messages, the feed.
  ['https://www.instagram.com/', null],
  ['https://www.instagram.com/?variant=following', null],
  ['https://www.instagram.com/reel/C1a2B3c4D5e/comments/', null],
  ['https://www.instagram.com/some.user_1/reel/C1a2B3c4D5e/', null, 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
  ['https://www.instagram.com/p/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/some.user_1/p/C1a2B3c4D5e/', null],
  ['https://www.instagram.com/stories/some.user_1/3141592653589793238/', null],
  ['https://www.instagram.com/stories/highlights/17900000000000000/', null],
  ['https://www.instagram.com/some.user_1/', null],
  ['https://www.instagram.com/some.user_1/tagged/', null],
  ['https://www.instagram.com/explore/', null],
  ['https://www.instagram.com/explore/search/keyword/?q=reels', null],
  ['https://www.instagram.com/explore/tags/reels/', null],
  ['https://www.instagram.com/direct/inbox/', null],
  ['https://www.instagram.com/direct/t/1234567890/', null],
  ['https://www.instagram.com/accounts/login/?next=%2Freels%2F', null],
  // Instagram pages that are not usernames, followed by /reels/: not a profile tab.
  ['https://www.instagram.com/explore/reels/', null],
  ['https://www.instagram.com/stories/reels/', null],
  ['https://www.instagram.com/direct/reels/', null],
  ['https://www.instagram.com/p/reels/', null],
  ['https://www.instagram.com/tv/reels/', null],
  // Not Reels routes, or not Instagram.
  ['https://www.instagram.com/reelsy/', null],
  ['https://www.instagram.com/REELS/', null],
  // Any username-shaped first segment counts (Chrome drops a rule whose pattern spells out {1,30}).
  ['https://www.instagram.com/a.very.long.username.over.30.chars/reels/', 'https://www.instagram.com/a.very.long.username.over.30.chars/'],
  ['https://www.instagram.com/some.user_1/reels/extra/', null],
  ['https://help.instagram.com/reels/', null],
  ['https://l.instagram.com/?u=https%3A%2F%2Fwww.instagram.com%2Freels%2F', null],
  ['https://example.com/reels/', null],
  ['https://www.instagram.com.evil.example/reels/', null],
  ['https://notinstagram.com/reels/', null],
  ['https://evil.example/?next=https://www.instagram.com/reels/', null],
];

describe('Reels URL redirects (same cases for every implementation)', () => {
  for (const [input, expected, appExpected = expected] of REEL_CASES) {
    const name = appExpected === expected ? `${expected ?? 'unchanged'}` : `extension ${expected ?? 'unchanged'}, app ${appExpected ?? 'unchanged'}`;
    test(`${input} -> ${name}`, () => {
      assert.equal(core.getReelRedirect(input), expected, 'chrome-extension/content.js');
      assert.equal(applyDnrRules(input), expected, 'chrome-extension/rules.json');
      assert.equal(core.getReelRedirect(input, undefined, { app: true }), appExpected, 'content.js in the app');
      for (const [label, policy] of POLICIES) {
        assert.equal(policy.getReelRedirect(input), appExpected, `mobile-app navigationPolicy.ts (${label})`);
      }
    });
  }

  test('content.js resolves relative Reels links against the page URL', () => {
    assert.equal(core.getReelRedirect('/reels/REL_123/', 'https://www.instagram.com/'), 'https://www.instagram.com/p/REL_123/');
    assert.equal(core.getReelRedirect('/reel/REL_123/', 'https://www.instagram.com/'), 'https://www.instagram.com/p/REL_123/');
    assert.equal(core.getReelRedirect('/some.user/reel/REL_123/', 'https://www.instagram.com/'), null);
    assert.equal(core.classifyReelUrl('/someone/reels/', 'https://www.instagram.com/someone/').kind, 'profile-tab');
    assert.equal(core.classifyReelUrl('/reels/', 'https://www.instagram.com/').kind, 'feed');
    assert.equal(core.classifyReelUrl('/reels/X1/', 'https://www.instagram.com/').kind, 'viewer');
    assert.equal(core.classifyReelUrl('/reels/X1/', 'https://www.instagram.com/', { app: true }).kind, 'single');
    assert.equal(core.getReelRedirect('/some.user/reel/REL_123/', 'https://www.instagram.com/', { app: true }), 'https://www.instagram.com/reels/REL_123/');
    assert.equal(core.getReelRedirect('not a url'), null);
    assert.equal(core.getReelRedirect(''), null);
    assert.equal(core.getReelRedirect(null), null);
  });

  test('the reserved page names agree in content.js, navigationPolicy.ts and rules.json', () => {
    const allow = rules.find((rule) => rule.action.type === 'allow');
    const fromRule = /\(\?:([a-z|]+)\)/.exec(allow.condition.regexFilter)[1].split('|');
    assert.deepEqual([...fromRule].sort(), [...core.RESERVED_SEGMENTS].sort());
    const fromPolicy = /const RESERVED_SEGMENTS = \[([^\]]+)\]/.exec(readText('mobile-app/src/navigationPolicy.ts'))[1]
      .split(',').map((s) => s.trim().replace(/'/g, ''));
    assert.deepEqual([...fromPolicy].sort(), [...core.RESERVED_SEGMENTS].sort());
  });
});

// ------------------------------------------------------------------------------------------------
// App navigation policy
// ------------------------------------------------------------------------------------------------

const ALLOW = { action: 'allow' };
const SHIM = (target) => `https://l.instagram.com/?u=${encodeURIComponent(target)}&e=AT0abcdef`;
const NAVIGATION_CASES = [
  // [url, isTopFrame, expected (subset of the decision)]
  ['https://www.instagram.com/', true, ALLOW],
  ['https://www.instagram.com/p/C1a2B3c4D5e/', true, ALLOW],
  // A reel opens in Instagram's full-screen player, which the injected blocker locks to that reel.
  ['https://www.instagram.com/some.user_1/reel/C1a2B3c4D5e/', true, { action: 'redirect', target: 'https://www.instagram.com/reels/C1a2B3c4D5e/', reason: 'reels' }],
  ['https://www.instagram.com/reel/C1a2B3c4D5e/', true, { action: 'redirect', target: 'https://www.instagram.com/reels/C1a2B3c4D5e/', reason: 'reels' }],
  ['https://www.instagram.com/stories/some.user_1/3141592653589793238/', true, ALLOW],
  ['https://www.instagram.com/accounts/login/', true, ALLOW],
  ['https://www.instagram.com/challenge/?next=/', true, ALLOW],
  ['https://instagram.com/', true, ALLOW],
  ['https://help.instagram.com/', true, ALLOW],
  ['https://accountscenter.instagram.com/', true, ALLOW],
  ['about:blank', true, ALLOW],
  ['https://www.instagram.com/reels/', true, { action: 'redirect', target: 'https://www.instagram.com/', reason: 'reels' }],
  ['https://www.instagram.com/reels/C1a2B3c4D5e/?igsh=abc', true, ALLOW],
  ['http://www.instagram.com/reels/C1a2B3c4D5e/', true, { action: 'redirect', target: 'https://www.instagram.com/reels/C1a2B3c4D5e/', reason: 'https' }],
  ['https://www.instagram.com/some.user_1/reels/', true, { action: 'redirect', target: 'https://www.instagram.com/some.user_1/', reason: 'reels' }],
  ['http://www.instagram.com/p/C1a2B3c4D5e/', true, { action: 'redirect', target: 'https://www.instagram.com/p/C1a2B3c4D5e/', reason: 'https' }],
  // The link shim: Instagram targets load directly (Reels routes resolved), other sites are named.
  [SHIM('https://www.instagram.com/p/C1a2B3c4D5e/'), true, { action: 'redirect', target: 'https://www.instagram.com/p/C1a2B3c4D5e/', reason: 'link-shim' }],
  [SHIM('https://www.instagram.com/reels/'), true, { action: 'redirect', target: 'https://www.instagram.com/', reason: 'link-shim' }],
  [SHIM('https://example.com/page?x=1'), true, { action: 'block', reason: 'external-site', url: 'https://example.com/page?x=1', host: 'example.com', notify: true }],
  [SHIM('javascript:alert(1)'), true, { action: 'block', reason: 'invalid-url', notify: true }],
  ['https://l.instagram.com/', true, { action: 'block', reason: 'invalid-url', notify: true }],
  ['https://example.com/', true, { action: 'block', reason: 'external-site', host: 'example.com', notify: true }],
  ['https://www.facebook.com/login.php', true, { action: 'block', reason: 'external-site', host: 'www.facebook.com', notify: true }],
  ['https://www.instagram.com.evil.example/', true, { action: 'block', reason: 'external-site', notify: true }],
  ['https://evilinstagram.com/', true, { action: 'block', reason: 'external-site', notify: true }],
  ['instagram://user?username=someone', true, { action: 'block', reason: 'unsupported-scheme', notify: true }],
  ['mailto:someone@example.com', true, { action: 'block', reason: 'unsupported-scheme', notify: true }],
  ['data:text/html,hello', true, { action: 'block', reason: 'unsupported-scheme', notify: true }],
  ['not a url', true, { action: 'block', reason: 'invalid-url', notify: true }],
  ['https://www.facebook.com/instagram/login_sync/', false, ALLOW],
  ['https://static.cdninstagram.com/rsrc.php', false, ALLOW],
  ['about:srcdoc', false, ALLOW],
  ['instagram://camera', false, { action: 'block', reason: 'unsupported-scheme', notify: false }],
  // Android: react-native-webview does not report the frame (isTopFrame undefined). Treated as the
  // top frame, so other websites stay blocked; page-made about:/blob:/data: content passes silently.
  ['https://example.com/', undefined, { action: 'block', reason: 'external-site', host: 'example.com', notify: true }],
  ['https://www.instagram.com/', undefined, ALLOW],
  ['https://www.instagram.com/reels/C1a2B3c4D5e/', undefined, ALLOW],
  ['https://www.instagram.com/reel/C1a2B3c4D5e/', undefined, { action: 'redirect', target: 'https://www.instagram.com/reels/C1a2B3c4D5e/', reason: 'reels' }],
  ['intent://instagram.com/_n/mainfeed/#Intent;package=com.instagram.android;scheme=https;end', undefined, { action: 'block', reason: 'unsupported-scheme', notify: true }],
  ['instagram://reels_home', undefined, { action: 'block', reason: 'unsupported-scheme', notify: true }],
  ['blob:https://www.instagram.com/0b1c2d3e-0000-4000-8000-000000000000', undefined, ALLOW],
  ['data:text/html,hello', undefined, ALLOW],
  ['about:srcdoc', undefined, ALLOW],
  ['not a url', undefined, { action: 'block', reason: 'invalid-url', notify: true }],
];

describe('App navigation policy (iPhone/Android)', () => {
  for (const [label, policy] of POLICIES) {
    describe(label, () => {
      for (const [url, isTopFrame, expected] of NAVIGATION_CASES) {
        test(`${isTopFrame === undefined ? 'unknown frame (Android)' : isTopFrame ? 'top frame' : 'sub-frame'} ${url} -> ${expected.action}${expected.reason ? ` (${expected.reason})` : ''}`, () => {
          const decision = policy.decideNavigation(url, isTopFrame);
          for (const [key, value] of Object.entries(expected)) {
            assert.equal(decision[key], value, `decision.${key} for ${url}: ${JSON.stringify(decision)}`);
          }
          if (expected.action === 'allow') assert.deepEqual(Object.keys(decision), ['action']);
        });
      }

      test('a non-Instagram URL is rejected (required case)', () => {
        assert.equal(policy.decideNavigation('https://example.com/some/page', true).action, 'block');
      });

      test('a single reel opens in the full-screen player; its post page stays (required case)', () => {
        assert.deepEqual({ ...policy.decideNavigation('https://www.instagram.com/p/C1a2B3c4D5e/', true) }, ALLOW);
        assert.deepEqual({ ...policy.decideNavigation('https://www.instagram.com/reels/C1a2B3c4D5e/', true) }, ALLOW);
        assert.equal(policy.decideNavigation('https://www.instagram.com/some.user/reel/C1a2B3c4D5e/', true).target, 'https://www.instagram.com/reels/C1a2B3c4D5e/');
        assert.equal(policy.decideNavigation('https://www.instagram.com/reels/', true).target, 'https://www.instagram.com/');
      });

      test('pasted links ("Open Instagram link") are normalized, then go through the same policy', () => {
        assert.equal(policy.normalizeUserUrl('  instagram.com/reels/C1a2B3c4D5e/ '), 'https://instagram.com/reels/C1a2B3c4D5e/');
        assert.equal(policy.normalizeUserUrl('https://www.instagram.com/p/X/'), 'https://www.instagram.com/p/X/');
        assert.equal(policy.normalizeUserUrl('   '), null);
        const pasted = policy.decideNavigation(policy.normalizeUserUrl('www.instagram.com/reel/C1a2B3c4D5e/?igsh=x'), true);
        assert.equal(pasted.action, 'redirect');
        assert.equal(pasted.target, 'https://www.instagram.com/reels/C1a2B3c4D5e/');
        assert.equal(policy.decideNavigation(policy.normalizeUserUrl('instagram.com/reels/'), true).target, 'https://instagram.com/');
        assert.equal(policy.decideNavigation(policy.normalizeUserUrl('example.com'), true).action, 'block');
        assert.equal(policy.decideNavigation(policy.normalizeUserUrl('javascript:alert(1)'), true).action, 'block');
      });

      test('isInstagramUrl only accepts http(s) Instagram URLs', () => {
        assert.equal(policy.isInstagramUrl('https://www.instagram.com/direct/inbox/'), true);
        assert.equal(policy.isInstagramUrl('https://www.facebook.com/'), false);
        assert.equal(policy.isInstagramUrl('instagram://x'), false);
        assert.equal(policy.isInstagramUrl(null), false);
        assert.equal(policy.HOME_URL, 'https://www.instagram.com/?variant=following');
        assert.deepEqual(policy.decideNavigation(policy.HOME_URL, true), { action: 'allow' }, 'the start page loads as it is');
      });

      test('unwrapLinkShim returns only http(s) targets of l.instagram.com', () => {
        assert.equal(policy.unwrapLinkShim(SHIM('https://example.com/a b')), 'https://example.com/a%20b');
        assert.equal(policy.unwrapLinkShim(SHIM('ftp://example.com/')), null);
        assert.equal(policy.unwrapLinkShim('https://www.instagram.com/?u=https://example.com/'), null);
        assert.equal(policy.unwrapLinkShim('https://l.instagram.com/?x=1'), null);
      });
    });
  }

  test('buildNavigationScript only navigates Instagram pages and escapes the target', () => {
    const target = 'https://www.instagram.com/reel/a"b\'c</script>/';
    const script = policyNode.buildNavigationScript(target);
    for (const [hostname, expectAssign] of [['www.instagram.com', true], ['instagram.com', true], ['www.facebook.com', false], ['instagram.com.evil.example', false]]) {
      const assigned = [];
      const context = vm.createContext({ location: { hostname, assign: (u) => assigned.push(u) } });
      assert.equal(vm.runInContext(script, context), true);
      assert.deepEqual(assigned, expectAssign ? [target] : [], hostname);
    }
  });
});

// ------------------------------------------------------------------------------------------------
// Injected blocker runtime in a simulated browser window
// ------------------------------------------------------------------------------------------------

/**
 * Minimal window/document stand-in: enough for the blocker's redirect and navigation wiring.
 * DOM hiding needs a real page and is covered by the live smoke test (scripts/chrome-smoke-test.js).
 */
function createFakeBrowser(href, { navigationApi = false, storage = null } = {}) {
  const url = new URL(href);
  const log = { replace: [], assign: [], pushState: [], replaceState: [], styles: [] };
  const listeners = new Map();
  const navigateListeners = [];
  const timers = [];

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.cancelable = Boolean(init.cancelable);
      this.detail = init.detail;
      this.defaultPrevented = false;
      this.button = 0;
      this.path = [];
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopImmediatePropagation() {
      this.stopped = true;
    }
    composedPath() {
      return this.path;
    }
  }
  class FakeCustomEvent extends FakeEvent {}

  const originalPushState = function (state, title, next) {
    log.pushState.push(String(next));
    url.href = new URL(String(next), url.href).href;
  };
  const originalReplaceState = function (state, title, next) {
    log.replaceState.push(String(next));
    url.href = new URL(String(next), url.href).href;
  };

  const win = {
    location: {
      get href() {
        return url.href;
      },
      get hostname() {
        return url.hostname;
      },
      get pathname() {
        return url.pathname;
      },
      replace: (next) => log.replace.push(String(next)),
      assign: (next) => log.assign.push(String(next)),
    },
    history: { pushState: originalPushState, replaceState: originalReplaceState },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) {
        fn.call(win, event);
        if (event.stopped) break;
      }
      return !event.defaultPrevented;
    },
    setTimeout(fn) {
      timers.push(fn);
      return timers.length;
    },
    console,
    URL,
    Set,
    Event: FakeEvent,
    CustomEvent: FakeCustomEvent,
    MutationObserver: class {
      observe() {}
    },
  };
  if (navigationApi) {
    win.navigation = { addEventListener: (type, fn) => type === 'navigate' && navigateListeners.push(fn) };
  }
  if (storage) win.sessionStorage = storage;
  win.window = win;
  win.document = {
    readyState: 'complete',
    head: {
      appendChild(el) {
        el.isConnected = true;
        log.styles.push(el.textContent);
      },
    },
    documentElement: { appendChild() {}, getAttribute: () => null, setAttribute() {}, removeAttribute() {} },
    createElement: (tag) => ({ tagName: tag.toUpperCase(), isConnected: false, textContent: '', setAttribute() {} }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  vm.createContext(win);

  return {
    win,
    log,
    listeners,
    originalPushState,
    FakeEvent,
    setUrl(next) {
      url.href = new URL(next, url.href).href;
    },
    run(script) {
      vm.runInContext(script, win, { filename: 'app-blocker.js' });
    },
    flushTimers() {
      for (let i = 0; i < 20 && timers.length; i++) timers.shift()();
    },
    /** Fires a Navigation API "navigate" event; returns whether the blocker cancelled it. */
    navigate(destination, navigationType = 'push', cancelable = true) {
      const event = { destination: { url: new URL(destination, url.href).href }, navigationType, cancelable, defaultPrevented: false };
      event.preventDefault = () => {
        event.defaultPrevented = true;
      };
      for (const fn of navigateListeners) fn(event);
      return event.defaultPrevented;
    },
  };
}

/** sessionStorage stand-in; one store can be shared by several fake documents (one app session). */
function fakeStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

function fakeAnchor(href) {
  return {
    nodeType: 1,
    tagName: 'A',
    hasAttribute: (name) => name === 'href',
    getAttribute: (name) => (name === 'href' ? href : null),
  };
}

describe('Blocker runtime, extension behaviour (page-hook.js + content.js + content.css in one window)', () => {
  // The app bundle without its ANTIREEL_APP switch: what the extension's two scripts do together.
  const script = appBlocker.buildScript({ app: false });

  test('does nothing at all on non-Instagram pages', () => {
    for (const href of ['https://www.facebook.com/reels/', 'https://help.instagram.com/reels/', 'https://example.com/reels/']) {
      const browser = createFakeBrowser(href);
      browser.run(script);
      browser.flushTimers();
      assert.equal(browser.listeners.size, 0, `no listeners on ${href}`);
      assert.equal(browser.win.history.pushState, browser.originalPushState, `history untouched on ${href}`);
      assert.deepEqual(browser.log.styles, [], `no styles on ${href}`);
      assert.deepEqual([...browser.log.replace, ...browser.log.assign], [], `no navigation on ${href}`);
    }
  });

  test('redirects a directly loaded /reels/<id>/ page to the post page with location.replace', () => {
    const browser = createFakeBrowser('https://www.instagram.com/reels/C1a2B3c4D5e/?igsh=x');
    browser.run(script);
    assert.deepEqual(browser.log.replace, ['https://www.instagram.com/p/C1a2B3c4D5e/']);
    assert.deepEqual(browser.log.assign, []);
  });

  test('redirects a directly loaded Reels feed to the home feed, and a profile Reels tab to the profile', () => {
    const feed = createFakeBrowser('https://www.instagram.com/reels/');
    feed.run(script);
    assert.deepEqual(feed.log.replace, ['https://www.instagram.com/']);
    const tab = createFakeBrowser('https://www.instagram.com/some.user/reels/');
    tab.run(script);
    assert.deepEqual(tab.log.replace, ['https://www.instagram.com/some.user/']);
  });

  test('leaves the feed, stories, posts, reels under their author and messages alone, and injects the CSS once', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    for (const next of ['/stories/some.user/3141592653589793238/', '/some.user/reel/C1a2B3c4D5e/', '/p/C1a2B3c4D5e/', '/direct/inbox/', '/explore/']) {
      browser.win.history.pushState({}, '', next);
    }
    browser.flushTimers();
    assert.equal(browser.log.pushState.length, 5);
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], []);
    assert.equal(browser.log.styles.length, 1);
    assert.match(browser.log.styles[0], /data-antireel-hidden/);
  });

  test('SPA navigation into the Reels feed (history.pushState) is cancelled and sent to the post page', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    browser.win.history.pushState({}, '', '/reels/SPA_123/');
    assert.deepEqual(browser.log.pushState, [], 'the Reels history entry is never created');
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/p/SPA_123/']);
  });

  test('the Reels menu entry (pushState /reels/) goes to the home feed', () => {
    const browser = createFakeBrowser('https://www.instagram.com/direct/inbox/');
    browser.run(script);
    browser.win.history.pushState({}, '', '/reels/');
    assert.deepEqual(browser.log.pushState, []);
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/']);
  });

  test("Instagram's stale Reels address (replaceState while on another page) is skipped, not redirected", () => {
    const browser = createFakeBrowser('https://www.instagram.com/direct/inbox/');
    browser.run(script);
    browser.win.history.replaceState({}, '', '/reels/STALE_1/');
    browser.flushTimers();
    assert.deepEqual(browser.log.replaceState, [], 'the stale address is not written');
    assert.equal(browser.win.location.href, 'https://www.instagram.com/direct/inbox/');
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], [], 'you stay in Messages');
  });

  test('replaceState from one Reels address to another (still on a Reels page) replaces the page', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    browser.setUrl('/reels/'); // e.g. reached without the hook seeing it
    browser.win.history.replaceState({}, '', '/reels/NEXT_2/');
    assert.deepEqual(browser.log.replaceState, []);
    assert.deepEqual(browser.log.replace, ['https://www.instagram.com/p/NEXT_2/']);
  });

  test('a profile Reels tab opened in-page (pushState) goes to the profile', () => {
    const browser = createFakeBrowser('https://www.instagram.com/some.user/');
    browser.run(script);
    browser.win.history.pushState({}, '', '/some.user/reels/');
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/some.user/']);
  });

  test('Navigation API: a navigation into the Reels feed is cancelled before it happens', () => {
    const browser = createFakeBrowser('https://www.instagram.com/', { navigationApi: true });
    browser.run(script);
    assert.equal(browser.navigate('/reels/NAV_456/'), true);
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/p/NAV_456/']);

    const other = createFakeBrowser('https://www.instagram.com/', { navigationApi: true });
    other.run(script);
    assert.equal(other.navigate('/p/NAV_456/'), false, 'posts pass');
    assert.equal(other.navigate('/some.user/reel/NAV_456/'), false, 'a reel under its author passes');
    assert.equal(other.navigate('/reels/X/', 'traverse', false), false, 'back/forward is left to popstate');
    assert.equal(other.navigate('/reels/STALE/', 'replace'), true, 'stale address is cancelled');
    assert.deepEqual([...other.log.replace, ...other.log.assign], [], 'without leaving the page');
  });

  test('popstate back onto a Reels URL replaces it', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    browser.setUrl('/reels/BACK_789/');
    browser.win.dispatchEvent(new browser.FakeEvent('popstate'));
    assert.deepEqual(browser.log.replace, ['https://www.instagram.com/p/BACK_789/']);
  });

  test('plain clicks on Reels links open the post page; modified clicks and other links pass through', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);

    const reelClick = new browser.FakeEvent('click', { cancelable: true });
    reelClick.path = [fakeAnchor('/reels/CLICK_1/')];
    browser.win.dispatchEvent(reelClick);
    assert.equal(reelClick.defaultPrevented, true);
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/p/CLICK_1/']);

    const fresh = createFakeBrowser('https://www.instagram.com/');
    fresh.run(script);
    const ctrlClick = new fresh.FakeEvent('click', { cancelable: true });
    ctrlClick.ctrlKey = true;
    ctrlClick.path = [fakeAnchor('/reels/CLICK_2/')];
    fresh.win.dispatchEvent(ctrlClick);
    for (const href of ['/some.user/reel/CLICK_3/', '/p/CLICK_4/', '/stories/some.user/1/', '/some.user/']) {
      const click = new fresh.FakeEvent('click', { cancelable: true });
      click.path = [fakeAnchor(href)];
      fresh.win.dispatchEvent(click);
      assert.equal(click.defaultPrevented, false, href);
    }
    assert.equal(ctrlClick.defaultPrevented, false);
    assert.deepEqual(fresh.log.assign, []);
  });

  test('"Original audio" clicked in the home feed keeps you in the feed (no reload)', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    const click = new browser.FakeEvent('click', { cancelable: true });
    click.path = [fakeAnchor('/reels/audio/41268887499376193/')];
    browser.win.dispatchEvent(click);
    assert.equal(click.defaultPrevented, true, 'the audio page does not open');
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], [], 'and the feed is not reloaded');

    const elsewhere = createFakeBrowser('https://www.instagram.com/p/ABC/');
    elsewhere.run(script);
    const click2 = new elsewhere.FakeEvent('click', { cancelable: true });
    click2.path = [fakeAnchor('/reels/audio/41268887499376193/')];
    elsewhere.win.dispatchEvent(click2);
    assert.deepEqual(elsewhere.log.assign, ['https://www.instagram.com/']);
  });

  test('a second redirect within the guard window is ignored (no redirect loops)', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    browser.win.history.pushState({}, '', '/reels/FIRST/');
    browser.win.history.pushState({}, '', '/reels/SECOND/');
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/p/FIRST/']);
  });

  test('works when <html> does not exist yet at document start (Chrome timing)', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    const { head, documentElement } = browser.win.document;
    browser.win.document.head = null;
    browser.win.document.documentElement = null;
    browser.run(script);
    assert.ok(browser.listeners.size > 0, 'listeners registered despite the missing root element');
    browser.win.history.pushState({}, '', '/reels/EARLY_1/');
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/p/EARLY_1/']);
    assert.deepEqual(browser.log.styles, [], 'style waits for a root element');
    browser.win.document.head = head;
    browser.win.document.documentElement = documentElement;
    browser.flushTimers();
    assert.equal(browser.log.styles.length, 1, 'style added once the root element exists');

    const direct = createFakeBrowser('https://www.instagram.com/reels/EARLY_2/');
    direct.win.document.head = null;
    direct.win.document.documentElement = null;
    direct.run(script);
    assert.deepEqual(direct.log.replace, ['https://www.instagram.com/p/EARLY_2/']);
  });

  test('running the script twice in one document does not double-register', () => {
    const browser = createFakeBrowser('https://www.instagram.com/');
    browser.run(script);
    const counts = [...browser.listeners.values()].map((list) => list.length);
    browser.run(script);
    assert.deepEqual([...browser.listeners.values()].map((list) => list.length), counts);
  });
});

describe('Blocker runtime, app behaviour (the app bundle: reels full screen, locked to one)', () => {
  const script = appBlocker.buildScript();

  test('the app bundle carries the app switch; the extension variant does not', () => {
    assert.match(script, /var ANTIREEL_APP = true;/);
    assert.doesNotMatch(appBlocker.buildScript({ app: false }), /ANTIREEL_APP = true/);
  });

  test('does nothing at all on non-Instagram pages', () => {
    for (const href of ['https://www.facebook.com/reels/X/', 'https://example.com/some.user/reel/X/']) {
      const browser = createFakeBrowser(href);
      browser.run(script);
      browser.flushTimers();
      assert.equal(browser.listeners.size, 0, `no listeners on ${href}`);
      assert.deepEqual([...browser.log.replace, ...browser.log.assign], [], `no navigation on ${href}`);
    }
  });

  test('a directly loaded /reels/<id>/ stays: it is the full-screen player of that reel', () => {
    const browser = createFakeBrowser('https://www.instagram.com/reels/C1a2B3c4D5e/?igsh=x');
    browser.run(script);
    browser.flushTimers();
    browser.win.dispatchEvent(new browser.FakeEvent('popstate'));
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], []);
  });

  test('/reel/<id>/ and /<user>/reel/<id>/ open the full-screen player; the Reels feed and tab still do not', () => {
    for (const [from, to] of [
      ['https://www.instagram.com/reel/C1a2B3c4D5e/', 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
      ['https://www.instagram.com/some.user/reel/C1a2B3c4D5e/?igsh=x', 'https://www.instagram.com/reels/C1a2B3c4D5e/'],
      ['https://www.instagram.com/reels/', 'https://www.instagram.com/'],
      ['https://www.instagram.com/reels/audio/123/', 'https://www.instagram.com/'],
      ['https://www.instagram.com/some.user/reels/', 'https://www.instagram.com/some.user/'],
    ]) {
      const browser = createFakeBrowser(from);
      browser.run(script);
      assert.deepEqual(browser.log.replace, [to], from);
    }
  });

  test('an in-page navigation into a reel becomes a fresh load of its full-screen player', () => {
    for (const next of ['/reels/SPA_1/', '/some.user/reel/SPA_1/', '/reel/SPA_1/']) {
      const browser = createFakeBrowser('https://www.instagram.com/');
      browser.run(script);
      browser.win.history.pushState({}, '', next);
      assert.deepEqual(browser.log.pushState, [], `${next}: no history entry without a fresh load`);
      assert.deepEqual(browser.log.assign, ['https://www.instagram.com/reels/SPA_1/'], next);
    }
  });

  test('on the player, Instagram may rewrite the reel\'s own address, but not move on to another reel', () => {
    const browser = createFakeBrowser('https://www.instagram.com/reels/OWN_1/');
    browser.run(script);
    browser.win.history.replaceState({}, '', '/reels/OWN_1/');
    browser.win.history.pushState({}, '', '/reels/OWN_1/?x=1');
    assert.deepEqual(browser.log.replaceState, ['/reels/OWN_1/']);
    assert.deepEqual(browser.log.pushState, ['/reels/OWN_1/?x=1']);
    browser.win.history.replaceState({}, '', '/reels/NEXT_2/');
    assert.deepEqual(browser.log.replaceState, ['/reels/OWN_1/'], 'the next reel\'s address is not written');
    assert.equal(browser.win.location.pathname, '/reels/OWN_1/');
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], [], 'and the player is not reloaded');
  });

  test("Instagram's stale Reels address on another page is still skipped, not followed", () => {
    const browser = createFakeBrowser('https://www.instagram.com/direct/inbox/');
    browser.run(script);
    browser.win.history.replaceState({}, '', '/reels/STALE_1/');
    browser.flushTimers();
    assert.deepEqual(browser.log.replaceState, []);
    assert.equal(browser.win.location.href, 'https://www.instagram.com/direct/inbox/');
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], []);
  });

  test('Navigation API: into a reel from elsewhere is a fresh load (not cancelled again); on the player it cannot move on', () => {
    const browser = createFakeBrowser('https://www.instagram.com/', { navigationApi: true });
    browser.run(script);
    assert.equal(browser.navigate('/reels/NAV_1/'), true, 'cancelled');
    assert.deepEqual(browser.log.assign, ['https://www.instagram.com/reels/NAV_1/'], '... and loaded fresh');
    assert.equal(browser.navigate('https://www.instagram.com/reels/NAV_1/'), false, 'the load AntiReel started passes');

    const player = createFakeBrowser('https://www.instagram.com/reels/NAV_2/', { navigationApi: true });
    player.run(script);
    assert.equal(player.navigate('/reels/NAV_2/', 'reload'), false, 'reloading the reel passes');
    assert.equal(player.navigate('/reels/NAV_3/', 'replace'), true, 'moving on to another reel is cancelled');
    assert.equal(player.navigate('/reels/NAV_2/?a=1', 'replace'), false, 'its own address passes');
    assert.deepEqual([...player.log.replace, ...player.log.assign], []);
    assert.equal(player.navigate('/some.user/reel/NAV_4/'), true, 'a link to another reel ...');
    assert.deepEqual(player.log.assign, ['https://www.instagram.com/reels/NAV_4/'], '... opens that reel full screen');
  });

  test('clicks on reel links open the full-screen player; posts and modified clicks pass through', () => {
    for (const href of ['/some.user/reel/CLICK_1/', '/reel/CLICK_1/', '/reels/CLICK_1/']) {
      const browser = createFakeBrowser('https://www.instagram.com/');
      browser.run(script);
      const click = new browser.FakeEvent('click', { cancelable: true });
      click.path = [fakeAnchor(href)];
      browser.win.dispatchEvent(click);
      assert.equal(click.defaultPrevented, true, href);
      assert.deepEqual(browser.log.assign, ['https://www.instagram.com/reels/CLICK_1/'], href);
    }
    const fresh = createFakeBrowser('https://www.instagram.com/');
    fresh.run(script);
    for (const href of ['/p/CLICK_2/', '/stories/some.user/1/', '/some.user/']) {
      const click = new fresh.FakeEvent('click', { cancelable: true });
      click.path = [fakeAnchor(href)];
      fresh.win.dispatchEvent(click);
      assert.equal(click.defaultPrevented, false, href);
    }
    const ctrl = new fresh.FakeEvent('click', { cancelable: true });
    ctrl.ctrlKey = true;
    ctrl.path = [fakeAnchor('/some.user/reel/CLICK_3/')];
    fresh.win.dispatchEvent(ctrl);
    assert.equal(ctrl.defaultPrevented, false);
    assert.deepEqual(fresh.log.assign, []);
  });

  test('a click on the reel the player already shows does not reload it', () => {
    const browser = createFakeBrowser('https://www.instagram.com/reels/SAME_1/');
    browser.run(script);
    const click = new browser.FakeEvent('click', { cancelable: true });
    click.path = [fakeAnchor('/reels/SAME_1/')];
    browser.win.dispatchEvent(click);
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], []);
  });

  test('a load of the plain home feed opens Following instead; For you and other pages stay', () => {
    const storage = fakeStorage();
    const home = createFakeBrowser('https://www.instagram.com/', { storage });
    home.run(script);
    assert.deepEqual(home.log.replace, ['https://www.instagram.com/?variant=following']);
    for (const href of [
      'https://www.instagram.com/?variant=following',
      'https://www.instagram.com/?variant=home',
      'https://www.instagram.com/?variant=favorites',
      'https://www.instagram.com/some.user/',
      'https://www.instagram.com/direct/inbox/',
    ]) {
      const page = createFakeBrowser(href, { storage: fakeStorage() });
      page.run(script);
      page.flushTimers();
      assert.deepEqual([...page.log.replace, ...page.log.assign], [], href);
    }
    const extension = createFakeBrowser('https://www.instagram.com/', { storage: fakeStorage() });
    extension.run(appBlocker.buildScript({ app: false }));
    extension.flushTimers();
    assert.deepEqual([...extension.log.replace, ...extension.log.assign], [], 'the extension leaves the home feed as it is');
  });

  test('should Instagram send Following back to the plain home feed, the app does not reload again', () => {
    const storage = fakeStorage();
    const first = createFakeBrowser('https://www.instagram.com/', { storage });
    first.run(script);
    assert.equal(first.log.replace.length, 1);
    const bounced = createFakeBrowser('https://www.instagram.com/', { storage });
    bounced.run(script);
    bounced.win.dispatchEvent(new bounced.FakeEvent('popstate'));
    bounced.flushTimers();
    assert.deepEqual([...bounced.log.replace, ...bounced.log.assign], [], 'For you is shown rather than a reload loop');
    storage.setItem('antireel:following', String(Date.now() - 60000));
    const later = createFakeBrowser('https://www.instagram.com/', { storage });
    later.run(script);
    assert.deepEqual(later.log.replace, ['https://www.instagram.com/?variant=following'], 'a minute later it opens Following again');
    const noStorage = createFakeBrowser('https://www.instagram.com/');
    noStorage.run(script);
    assert.deepEqual([...noStorage.log.replace, ...noStorage.log.assign], [], 'without storage there is no loop guard, so it stays');
  });

  test("Instagram's Home tab opens Following in the page; on Following it scrolls to the top", () => {
    const browser = createFakeBrowser('https://www.instagram.com/direct/inbox/', { storage: fakeStorage() });
    const popped = [];
    browser.win.PopStateEvent = class extends browser.FakeEvent {
      constructor(type, init) {
        super(type, init);
        popped.push(type);
      }
    };
    let scrolled = 0;
    browser.win.scrollTo = () => scrolled++;
    browser.run(script);
    for (const href of ['/', 'https://www.instagram.com/']) {
      const click = new browser.FakeEvent('click', { cancelable: true });
      click.path = [fakeAnchor(href)];
      browser.win.dispatchEvent(click);
      assert.equal(click.defaultPrevented, true, href);
    }
    assert.deepEqual(browser.log.pushState, ['/?variant=following'], 'one in-page step to Following');
    assert.deepEqual(popped, ['popstate'], "Instagram's router is told");
    assert.equal(scrolled, 1, 'the second tap, on Following, scrolls to the top');
    assert.deepEqual([...browser.log.replace, ...browser.log.assign], [], 'no reload');
    for (const href of ['/?variant=home', '/some.user/']) {
      const click = new browser.FakeEvent('click', { cancelable: true });
      click.path = [fakeAnchor(href)];
      browser.win.dispatchEvent(click);
      assert.equal(click.defaultPrevented, false, `${href} is left to Instagram`);
    }

    const old = createFakeBrowser('https://www.instagram.com/some.user/', { storage: fakeStorage() });
    old.run(script);
    const click = new old.FakeEvent('click', { cancelable: true });
    click.path = [fakeAnchor('/')];
    old.win.dispatchEvent(click);
    assert.deepEqual(old.log.assign, ['https://www.instagram.com/?variant=following'], 'without PopStateEvent: a fresh load');

    const extension = createFakeBrowser('https://www.instagram.com/some.user/');
    extension.run(appBlocker.buildScript({ app: false }));
    const plain = new extension.FakeEvent('click', { cancelable: true });
    plain.path = [fakeAnchor('/')];
    extension.win.dispatchEvent(plain);
    assert.equal(plain.defaultPrevented, false, 'the extension leaves the Home tab alone');
  });
});

// ------------------------------------------------------------------------------------------------
// Static validation: Chrome extension
// ------------------------------------------------------------------------------------------------

function pngInfo(file) {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a', `${file} is a PNG`);
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25] };
}

const INSTAGRAM_MATCHES = ['*://instagram.com/*', '*://www.instagram.com/*', '*://m.instagram.com/*'];

describe('Chrome extension manifest.json', () => {
  test('is Manifest V3 with basic metadata', () => {
    assert.equal(manifest.manifest_version, 3);
    assert.equal(typeof manifest.name, 'string');
    assert.ok(manifest.name.length > 0 && manifest.name.length <= 75);
    assert.match(manifest.version, /^\d+(\.\d+){0,3}$/);
    assert.ok(manifest.description.length <= 132);
    assert.ok(Number(manifest.minimum_chrome_version) >= 111, 'world: MAIN needs Chrome 111+');
  });

  test('requests only the declarativeNetRequest permission and Instagram hosts', () => {
    assert.deepEqual(manifest.permissions, ['declarativeNetRequestWithHostAccess']);
    assert.deepEqual(manifest.host_permissions, INSTAGRAM_MATCHES);
    assert.equal(manifest.optional_permissions, undefined);
    assert.equal(manifest.web_accessible_resources, undefined);
    assert.equal(manifest.background, undefined);
  });

  test('declares rules.json as its only static DNR ruleset', () => {
    const resources = manifest.declarative_net_request.rule_resources;
    assert.equal(resources.length, 1);
    assert.equal(resources[0].enabled, true);
    assert.ok(fs.existsSync(path.join(EXT_DIR, resources[0].path)));
  });

  test('content scripts run at document_start on Instagram only, with the history hook in the MAIN world', () => {
    const [hook, main] = manifest.content_scripts;
    assert.equal(manifest.content_scripts.length, 2);
    for (const entry of manifest.content_scripts) {
      assert.deepEqual(entry.matches, INSTAGRAM_MATCHES);
      assert.equal(entry.run_at, 'document_start');
      assert.notEqual(entry.all_frames, true);
      for (const file of [...(entry.js || []), ...(entry.css || [])]) {
        assert.ok(fs.existsSync(path.join(EXT_DIR, file)), `${file} exists`);
      }
    }
    assert.deepEqual(hook.js, ['page-hook.js']);
    assert.equal(hook.world, 'MAIN');
    assert.deepEqual(main.js, ['content.js']);
    assert.deepEqual(main.css, ['content.css']);
    assert.equal(main.world, undefined, 'content.js stays in the isolated world');
  });

  test('icons exist with the declared sizes', () => {
    for (const [size, file] of Object.entries(manifest.icons)) {
      const info = pngInfo(path.join(EXT_DIR, file));
      assert.equal(info.width, Number(size));
      assert.equal(info.height, Number(size));
    }
  });

  test('blocker scripts make no network requests and use no eval/innerHTML', () => {
    for (const file of ['content.js', 'page-hook.js']) {
      const source = fs.readFileSync(path.join(EXT_DIR, file), 'utf8');
      const forbiddenUses = ['fetch(', 'XMLHttpRequest', 'import(', 'eval(', 'new Function', '.innerHTML', '.outerHTML', 'insertAdjacentHTML', 'sendBeacon', 'WebSocket', 'chrome.'];
      for (const forbidden of forbiddenUses) {
        assert.ok(!source.includes(forbidden), `${file} must not use ${forbidden}`);
      }
    }
  });

  test('content.css contains the shared hidden-marker rule and balanced braces', () => {
    const css = readText('chrome-extension/content.css');
    assert.match(css, /\[data-antireel-hidden\]\s*\{\s*display:\s*none !important;/);
    assert.doesNotMatch(css, /(^|[\s,{])\.[a-z_][\w-]*/i, 'no class selectors: Instagram generates its class names');
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  });
});

describe('Chrome extension rules.json', () => {
  test('has unique positive integer ids', () => {
    const ids = rules.map((rule) => rule.id);
    assert.ok(ids.every((id) => Number.isInteger(id) && id > 0));
    assert.equal(new Set(ids).size, ids.length);
  });

  test('every rule is a main-frame regex redirect to https://(www.|m.)instagram.com, or the one allow rule', () => {
    for (const rule of rules) {
      assert.ok(Number.isInteger(rule.priority) && rule.priority >= 1, `rule ${rule.id} priority`);
      if (rule.action.type === 'allow') {
        assert.equal(rule.action.redirect, undefined);
      } else {
        assert.equal(rule.action.type, 'redirect');
        assert.match(rule.action.redirect.regexSubstitution, /^https:\/\/\\1instagram\.com\//);
      }
      assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
      assert.equal(rule.condition.isUrlFilterCaseSensitive, true);
      assert.equal(rule.condition.urlFilter, undefined);
      assert.ok(rule.condition.regexFilter.startsWith('^https?://(www\\.|m\\.|)instagram\\.com/'));
    }
    assert.equal(rules.filter((rule) => rule.action.type === 'allow').length, 1);
  });

  test('regexes compile, avoid features RE2 lacks, and reference existing groups', () => {
    for (const rule of rules) {
      const pattern = rule.condition.regexFilter;
      assert.doesNotThrow(() => new RegExp(pattern));
      assert.doesNotMatch(pattern, /\(\?[=!<]|\\[1-9]/, 'no lookaround or backreferences (unsupported by RE2)');
      // Chrome compiles each regexFilter with RE2 under a 2 KB memory cap and silently drops a rule
      // over it; a counted repeat of a character class (e.g. [A-Za-z0-9._]{1,30}) is enough to exceed it.
      assert.doesNotMatch(pattern, /\{\d*,?\d+\}/, 'no counted repetition (RE2 memory cap in Chrome)');
      const groups = new RegExp(`${pattern}|`).exec('').length - 1;
      for (const ref of (rule.action.redirect ? rule.action.redirect.regexSubstitution : '').match(/\\(\d)/g) || []) {
        assert.ok(Number(ref.slice(1)) <= groups, `${ref} exists in rule ${rule.id}`);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------
// Static validation: Expo app
// ------------------------------------------------------------------------------------------------

describe('Expo app configuration', () => {
  const appJson = readJson('mobile-app/app.json');
  const easJson = readJson('mobile-app/eas.json');
  const pkg = readJson('mobile-app/package.json');
  const expo = appJson.expo;

  test('app.json has a valid iOS app identity', () => {
    assert.equal(expo.name, 'AntiReel');
    assert.equal(expo.ios.bundleIdentifier, 'com.snapstudiosllc.antireel');
    assert.match(expo.slug, /^[a-z0-9-]+$/);
    assert.match(expo.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(expo.platforms, ['ios', 'android']);
    assert.match(expo.ios.bundleIdentifier, /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/);
    assert.match(expo.ios.buildNumber, /^\d+(\.\d+){0,2}$/);
    assert.equal(expo.ios.config.usesNonExemptEncryption, false);
  });

  test('app.json has a valid Android app identity', () => {
    // Java package rules: segments start with a letter, letters/digits/underscores only.
    assert.match(expo.android.package, /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/);
    assert.ok(Number.isInteger(expo.android.versionCode) && expo.android.versionCode >= 1);
    assert.equal(expo.android.package, 'com.snapstudiosllc.antireel');
  });

  test('no picture-in-picture or background audio (reels should not follow you out of the app)', () => {
    assert.equal((expo.ios.infoPlist || {}).UIBackgroundModes, undefined);
    assert.ok(!expo.plugins.some((plugin) => /PictureInPicture/i.test(String(plugin))));
    assert.match(readText('mobile-app/src/BrowserScreen.tsx'), /allowsPictureInPictureMediaPlayback=\{false\}/);
    assert.deepEqual(fs.readdirSync(path.join(APP_DIR, 'modules')), ['antireel-volume'], 'one native module: the volume buttons');
  });

  test('the volume-button module: one name on every side, and optional, so older builds keep working', () => {
    const dir = path.join(APP_DIR, 'modules', 'antireel-volume');
    const config = readJson('mobile-app/modules/antireel-volume/expo-module.config.json');
    assert.deepEqual(config.platforms, ['apple', 'android']);
    assert.deepEqual(config.apple.modules, ['AntiReelVolumeModule']);
    assert.deepEqual(config.android.modules, ['expo.modules.antireelvolume.AntiReelVolumeModule']);
    const swift = readText('mobile-app/modules/antireel-volume/ios/AntiReelVolumeModule.swift');
    const kotlin = readText('mobile-app/modules/antireel-volume/android/src/main/java/expo/modules/antireelvolume/AntiReelVolumeModule.kt');
    assert.match(swift, /public final class AntiReelVolumeModule: Module \{/);
    assert.match(kotlin, /^package expo\.modules\.antireelvolume$/m);
    assert.match(kotlin, /class AntiReelVolumeModule : Module\(\)/);
    for (const [side, source] of [['Swift', swift], ['Kotlin', kotlin]]) {
      assert.match(source, /Name\("AntiReelVolume"\)/, `${side} module name`);
      assert.match(source, /Events\("onVolumeChange"\)/, `${side} event`);
      assert.match(source, /sendEvent\("onVolumeChange"/, `${side} sends it`);
    }
    // The audio session mixes with other apps' sound and plays nothing itself.
    assert.match(swift, /setCategory\(\.ambient, mode: \.default, options: \[\.mixWithOthers\]\)/);
    assert.ok(fs.existsSync(path.join(dir, 'ios', 'AntiReelVolume.podspec')));
    // Builds made before the module (iOS and Android 1.0.0) get the same JavaScript over the air:
    // there the module is missing, and the app must run on without it.
    const index = readText('mobile-app/modules/antireel-volume/index.ts');
    assert.match(index, /requireOptionalNativeModule<AntiReelVolumeModule>\('AntiReelVolume'\)/);
    assert.doesNotMatch(index, /requireNativeModule\b/);
    const screen = readText('mobile-app/src/BrowserScreen.tsx');
    assert.match(screen, /if \(!AntiReelVolume\) return undefined;/);
    assert.match(screen, /AntiReelVolume\.addListener\('onVolumeChange'/);
    // ... and the page's blocker listens for what the app sends.
    assert.match(screen, /new Event\('antireel:soundon'\)/);
    assert.match(readText('chrome-extension/content.js'), /addEventListener\('antireel:soundon'/);
  });

  test('Android: no runtime permissions, no backups, no cleartext HTTP', () => {
    const android = expo.android;
    // [] = only what the libraries need (INTERNET); everything a web page could ask for is removed
    // from the merged manifest as well.
    assert.deepEqual(android.permissions, []);
    for (const permission of [
      'CAMERA',
      'RECORD_AUDIO',
      'ACCESS_FINE_LOCATION',
      'ACCESS_COARSE_LOCATION',
      'READ_EXTERNAL_STORAGE',
      'WRITE_EXTERNAL_STORAGE',
      'SYSTEM_ALERT_WINDOW',
    ]) {
      assert.ok(android.blockedPermissions.includes(`android.permission.${permission}`), permission);
    }
    assert.equal(android.allowBackup, false);
    // Cleartext traffic stays off (Android's default since API 28); nothing may switch it on.
    assert.equal(android.usesCleartextTraffic, undefined);
    assert.ok(!JSON.stringify(appJson).includes('usesCleartextTraffic'));
  });

  test('Android adaptive icon layers are 1024x1024 PNGs with transparency', () => {
    for (const key of ['foregroundImage', 'monochromeImage']) {
      const info = pngInfo(path.join(APP_DIR, expo.android.adaptiveIcon[key]));
      assert.deepEqual([info.width, info.height], [1024, 1024], key);
      assert.equal(info.colorType, 6, `${key}: RGBA`);
    }
    assert.match(expo.android.adaptiveIcon.backgroundColor, /^#[0-9A-Fa-f]{6}$/);
  });

  test('asks only for what uploads need and enforces strict TLS (App Transport Security)', () => {
    const infoPlist = expo.ios.infoPlist || {};
    // iPhone: Instagram's upload picker offers Take Photo or Video, which crashes an app without these
    // texts. iOS asks for each permission only when it is first used.
    assert.deepEqual(
      Object.keys(infoPlist).filter((key) => /UsageDescription$/.test(key)).sort(),
      ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSPhotoLibraryUsageDescription'],
    );
    for (const key of ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSPhotoLibraryUsageDescription']) {
      assert.match(infoPlist[key], /Instagram/, `${key} says what it is for`);
    }
    // Android: no camera, microphone or storage permission; the picker falls back to gallery/files.
    for (const permission of ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.READ_EXTERNAL_STORAGE']) {
      assert.ok(expo.android.blockedPermissions.includes(permission), permission);
    }
    // Replaces the template's ATS dictionary as a whole: no arbitrary, web-content or local-network
    // exceptions, and no per-domain exceptions.
    assert.deepEqual(infoPlist.NSAppTransportSecurity, { NSAllowsArbitraryLoads: false });
    assert.equal(expo.ios.entitlements, undefined);
    for (const file of ['src/BrowserScreen.tsx', 'src/navigationPolicy.ts']) {
      assert.ok(!readText(`mobile-app/${file}`).includes('NSAllowsArbitraryLoads'), file);
    }
  });

  test('app.json is either linked to an EAS project (eas init) or not linked at all', () => {
    // The repository ships linked to the maintainer's project; forks delete owner + extra.eas and
    // run `npx eas init`, which writes both back (docs/build-ios.md, step 3).
    const projectId = expo.extra && expo.extra.eas && expo.extra.eas.projectId;
    if (projectId === undefined) {
      assert.equal(expo.owner, undefined, 'owner without an EAS project id');
      return;
    }
    assert.match(projectId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    if (expo.owner !== undefined) assert.match(expo.owner, /^[a-z0-9][a-z0-9_-]*$/i);
  });

  test('over-the-air updates come only from the linked EAS project, on the preview channel', () => {
    // expo-updates checks https://u.expo.dev/<project id> at launch; a fork that unlinks the project
    // must drop the URL too (`npx eas update:configure` writes it back for its own project).
    const projectId = expo.extra && expo.extra.eas && expo.extra.eas.projectId;
    if (projectId === undefined) {
      assert.equal(expo.updates, undefined, 'update URL without an EAS project id');
      return;
    }
    assert.ok(pkg.dependencies['expo-updates'], 'expo-updates installed');
    assert.equal(expo.updates.url, `https://u.expo.dev/${projectId}`);
    // An update reaches only builds with the same runtime version, so each platform names the one
    // its installed builds were made with: iOS 1.1.0 (with the volume-button module), Android 1.0.0
    // (the released APK, without it). One `npx eas update` then reaches both (docs/development.md).
    assert.equal(expo.runtimeVersion, undefined, 'no shared runtime version: one per platform');
    assert.equal(expo.ios.runtimeVersion, '1.1.0');
    assert.equal(expo.android.runtimeVersion, '1.0.0');
    assert.equal(expo.version, '1.1.0');
    assert.equal(easJson.build.preview.channel, 'preview');
  });

  test('Android blocked permissions are listed once each', () => {
    const list = expo.android.blockedPermissions;
    assert.equal(new Set(list).size, list.length);
  });

  test('no stray Expo/EAS config outside mobile-app (EAS must be run from mobile-app/)', () => {
    for (const file of ['app.json', 'app.config.js', 'app.config.ts', 'eas.json']) {
      assert.ok(!fs.existsSync(path.join(ROOT, file)), `${file} at the repository root`);
    }
    // EAS reads .easignore only at the git root; a copy inside mobile-app/ would be silently ignored.
    assert.ok(!fs.existsSync(path.join(APP_DIR, '.easignore')));
    const gitignore = readText('.gitignore');
    for (const entry of ['node_modules/', 'mobile-app/ios/', 'mobile-app/android/']) {
      assert.ok(gitignore.split(/\r?\n/).includes(entry), `.gitignore keeps ${entry} out of the EAS upload`);
    }
  });

  test('icon is a 1024x1024 PNG without alpha; splash image exists', () => {
    const icon = pngInfo(path.join(APP_DIR, expo.icon));
    assert.deepEqual([icon.width, icon.height], [1024, 1024]);
    assert.equal(icon.colorType, 2, 'RGB without alpha channel');
    const splash = expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen');
    assert.ok(splash, 'expo-splash-screen plugin configured');
    assert.ok(fs.existsSync(path.join(APP_DIR, splash[1].image)));
  });

  test('eas.json has an internal-distribution preview profile for real devices', () => {
    assert.equal(easJson.build.preview.distribution, 'internal');
    assert.notEqual(easJson.build.preview.ios && easJson.build.preview.ios.simulator, true);
    // An APK installs directly on any Android phone (the default, an app bundle, does not).
    assert.equal(easJson.build.preview.android.buildType, 'apk');
    assert.ok(['local', 'remote'].includes(easJson.cli.appVersionSource));
    assert.match(easJson.cli.version, /^>= \d+\.\d+\.\d+$/);
  });

  test('native dependencies use the versions Expo SDK pins (bundledNativeModules.json)', () => {
    const bundled = requireAppModule('expo/bundledNativeModules.json');
    const installedExpo = requireAppModule('expo/package.json').version;
    assert.match(installedExpo, /^58\./, 'Expo SDK 58');
    for (const [name, range] of Object.entries(pkg.dependencies)) {
      if (name === 'expo') continue;
      assert.equal(range, bundled[name], `${name} should be ${bundled[name]}`);
    }
    assert.equal(requireAppModule('react-native-webview/package.json').version, '14.0.1');
  });

  test('the WebView is configured to keep every navigation inside the policy', () => {
    const screen = readText('mobile-app/src/BrowserScreen.tsx');
    assert.match(screen, /const ROUTE_ALL_URLS_THROUGH_POLICY = \['\*'\];/);
    assert.match(screen, /originWhitelist=\{ROUTE_ALL_URLS_THROUGH_POLICY\}/);
    assert.match(screen, /onShouldStartLoadWithRequest=\{onShouldStartLoadWithRequest\}/);
    assert.match(screen, /onOpenWindow=\{onOpenWindow\}/);
    assert.match(screen, /injectedJavaScriptBeforeContentLoaded=\{BLOCKER_SCRIPT\}/);
    assert.match(screen, /injectedJavaScriptBeforeContentLoadedForMainFrameOnly\n/);
    assert.match(screen, /mediaCapturePermissionGrantType="deny"/);
    assert.match(screen, /allowsLinkPreview=\{false\}/);
    assert.doesNotMatch(screen, /onMessage=/, 'no JS bridge exposed to web pages');
    assert.doesNotMatch(screen, /applicationNameForUserAgent|userAgent=/, 'user agent is not spoofed');
  });

  test('Android: back button, re-injection, renderer loss and iOS-only APIs are handled', () => {
    const screen = readText('mobile-app/src/BrowserScreen.tsx');
    assert.match(screen, /BackHandler\.addEventListener\('hardwareBackPress'/);
    // Android evaluates the "before content loaded" script at onPageStarted; run it again on load.
    assert.match(screen, /injectedJavaScript=\{IS_ANDROID \? BLOCKER_SCRIPT : undefined\}/);
    assert.match(screen, /onRenderProcessGone=\{onRenderProcessGone\}/);
    assert.match(screen, /mixedContentMode="never"/);
    // Android lets a navigation through when the JS answer takes > 250 ms: onLoadStart re-checks it.
    const loadStart = screen.slice(screen.indexOf('const onLoadStart'), screen.indexOf('const onLoadProgress'));
    assert.match(loadStart, /if \(IS_ANDROID\) \{[\s\S]*decideNavigation\(url, true\)[\s\S]*stopLoading\(\)/);
    // Alert.prompt and ActionSheetIOS do nothing on Android: each use must sit behind an Android branch.
    for (const api of ['Alert.prompt(', 'ActionSheetIOS.showActionSheetWithOptions(']) {
      const index = screen.indexOf(api);
      assert.ok(index > 0, api);
      const before = screen.slice(Math.max(0, screen.lastIndexOf('useCallback(', index)), index);
      assert.match(before, /if \(IS_ANDROID\) \{[\s\S]*return;/, `${api} is skipped on Android`);
    }
    assert.match(readText('mobile-app/src/components/LinkPrompt.tsx'), /onRequestClose=\{onCancel\}/);
  });

  test('"Try again" after a failed load always starts a fresh load', () => {
    // react-native-webview (Android and iOS) ignores a source whose URL equals the page the WebView
    // shows; after a failed load that is the failed URL, so only a new WebView key loads it again.
    const screen = readText('mobile-app/src/BrowserScreen.tsx');
    const navigate = screen.slice(screen.indexOf('const navigateTo'), screen.indexOf('const onShouldStartLoadWithRequest'));
    const direct = navigate.slice(navigate.indexOf('} else {'));
    assert.match(direct, /setSession\(\(prev\) => \(\{ uri: target, key: prev\.key \+ 1 \}\)\)/);
    assert.doesNotMatch(direct, /prev\.uri === target/);
  });

  test('the injected blocker module is generated from the current extension sources', () => {
    assert.ok(appBlocker.isUpToDate(), 'run: node scripts/build-app-blocker.js');
    assert.doesNotThrow(() => new vm.Script(appBlocker.buildScript()));
  });
});
