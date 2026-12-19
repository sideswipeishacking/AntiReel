#!/usr/bin/env node
/**
 * Live smoke test against the real instagram.com. Needs Chrome or Brave and network access.
 *
 *   node scripts/chrome-smoke-test.js --brave              logged-out lanes (Brave)
 *   node scripts/chrome-smoke-test.js                      logged-out lanes (Google Chrome)
 *   node scripts/chrome-smoke-test.js --brave --login      once: sign in to the test profile yourself
 *   node scripts/chrome-smoke-test.js --brave --logged-in  logged-out lanes plus the signed-in lane
 *   CHROME_PATH="/path/to/chromium" node scripts/chrome-smoke-test.js
 *
 * Lanes:
 *   1. Extension, logged out: chrome-extension/ loaded unpacked (Extensions.loadUnpacked over the
 *      DevTools pipe) into a throwaway headless profile. Checks the redirect rules on real requests,
 *      and the in-page layer (pushState, clicks, Instagram's stale replaceState) in a real browser.
 *   2. Extension, signed in (--logged-in): a persistent test profile outside the repository
 *      (ANTIREEL_PROFILE, default ~/.antireel-brave-profile or ~/.antireel-chrome-profile) in a
 *      visible window. You sign in to it yourself once with --login; the script never types
 *      credentials. Read-only: it scrolls, plays muted feed videos, clicks one feed reel, opens a
 *      profile, Explore and a story highlight of @instagram, and types one search. It never likes,
 *      follows, comments, posts or opens messages. It keeps one browser identity (no user-agent
 *      switching) and spaces its page loads, because Instagram challenges sessions that look
 *      automated.
 *   3. App bundle: the phone app's injected script (blockerScript.generated.ts) registered at
 *      document start in a throwaway headless profile with iPhone emulation, logged out.
 *
 * Your normal browser profile is never touched.
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXTENSION_DIR = path.resolve(__dirname, '..', 'chrome-extension');
const USE_BRAVE = process.argv.includes('--brave');
const LOGIN = process.argv.includes('--login');
const LOGGED_IN = process.argv.includes('--logged-in');
const BROWSER_NAME = USE_BRAVE ? 'Brave' : 'Chrome';
const TEST_PROFILE = process.env.ANTIREEL_PROFILE || path.join(os.homedir(), USE_BRAVE ? '.antireel-brave-profile' : '.antireel-chrome-profile');
const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  ...(USE_BRAVE
    ? [
        process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
        'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
        'C:/Program Files (x86)/BraveSoftware/Brave-Browser/Application/brave.exe',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        '/usr/bin/brave-browser',
      ]
    : [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
      ]),
].filter(Boolean);
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IG = 'https://www.instagram.com';
/** Pause between page loads in the signed-in lane. */
const PACE_MS = 8000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(input, output) {
    this.input = input;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    let buffer = '';
    output.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let end;
      while ((end = buffer.indexOf('\0')) !== -1) {
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message.id && this.pending.has(message.id)) {
          const { resolve, reject } = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) reject(new Error(`${message.error.message} ${message.error.data || ''}`.trim()));
          else resolve(message.result);
        } else if (message.method) {
          for (const listener of this.listeners) listener(message);
        }
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    this.input.write(`${JSON.stringify(message)}\0`);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`DevTools call timed out: ${method}`));
      }, 60000);
    });
  }
}

class Page {
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.documentRequests = [];
    cdp.listeners.push((message) => {
      if (message.sessionId !== sessionId || message.method !== 'Network.requestWillBeSent') return;
      if (message.params.type !== 'Document') return;
      this.documentRequests.push({
        url: message.params.request.url,
        redirectedFrom: message.params.redirectResponse ? message.params.redirectResponse.url : null,
        redirectStatus: message.params.redirectResponse ? message.params.redirectResponse.status : null,
      });
    });
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  async evaluate(expression) {
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'evaluation failed');
        return result.result.value;
      } catch (error) {
        if (!/context|navigat|Cannot find/i.test(error.message) || attempt === 19) throw error;
        await sleep(250);
      }
    }
    return undefined;
  }

  // A fresh Brave profile spends its first ~20 s fetching filter lists, so allow a slow first load.
  async waitForLoad(timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    await sleep(500);
    while (Date.now() < deadline) {
      const state = await this.evaluate('document.readyState').catch(() => null);
      if (state === 'complete') return;
      await sleep(250);
    }
    throw new Error('page did not finish loading');
  }

  async goto(url, settleMs = 3500) {
    this.documentRequests = [];
    await this.send('Page.navigate', { url });
    await this.waitForLoad();
    await sleep(settleMs);
    return this.evaluate('location.href');
  }

  /**
   * Where the browser's internal (307) redirects took `from` before anything was fetched: the
   * extension's rules, and Brave's own removal of tracking parameters such as igsh. Null if none.
   */
  internalRedirectTarget(from) {
    let url = from;
    for (let i = 0; i < 5; i++) {
      const hop = this.documentRequests.find((r) => r.redirectedFrom === url && r.redirectStatus === 307);
      if (!hop) break;
      url = hop.url;
    }
    return url === from ? null : url;
  }

  /** A document request to `url` (ignoring query and fragment) since the last goto. */
  requested(url) {
    return this.documentRequests.some((r) => r.url.split(/[?#]/)[0] === url);
  }

  async clickAt(x, y) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
      await sleep(60);
    }
  }

  /** What a person would see: Reels entry points, stories, feed, Explore grid, search. */
  measure() {
    return this.evaluate(`(() => {
      const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const all = (s) => [...document.querySelectorAll(s)];
      const main = document.querySelector('main, [role="main"]');
      const reelsNav = all('a[href="/reels/"], a[href="https://www.instagram.com/reels/"]').filter((a) => !a.closest('article'));
      const tabs = all('[role="tablist"] a[href]');
      const reelsTabs = tabs.filter((a) => /^\\/[A-Za-z0-9._]{1,30}\\/reels\\/?$/.test(a.getAttribute('href')));
      const tray = document.querySelector('[data-pagelet="story_tray"]');
      const articles = all('article');
      const feedVideos = all('article video');
      const postLinks = main ? [...main.querySelectorAll('a[href]')].filter((a) => /^\\/(?:[A-Za-z0-9._]{1,30}\\/)?(?:p|reel|reels)\\//.test(a.getAttribute('href'))) : [];
      const search = all('input').filter((i) => /search/i.test((i.getAttribute('aria-label') || '') + (i.getAttribute('placeholder') || '')));
      // A hidden Reels entry must not leave an empty box behind: the first visible element above it
      // has to be the menu itself (holding other visible links), not a leftover item wrapper.
      const gaps = reelsNav.filter((a) => !visible(a)).map((a) => {
        let e = a.parentElement;
        while (e && !visible(e)) e = e.parentElement;
        if (!e || [...e.querySelectorAll('a[href]')].some((x) => x !== a && visible(x))) return null;
        const r = e.getBoundingClientRect();
        return r.width * r.height > 0 ? e.tagName.toLowerCase() + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) : null;
      }).filter(Boolean);
      return {
        path: location.pathname,
        reelsNav: reelsNav.length, reelsNavVisible: reelsNav.filter(visible).length, reelsNavGaps: gaps,
        reelsTabs: reelsTabs.length, reelsTabsVisible: reelsTabs.filter(visible).length,
        otherTabsVisible: tabs.filter((a) => !reelsTabs.includes(a)).filter(visible).length,
        storyTray: !!tray, storyTrayVisible: visible(tray),
        articles: articles.length, articlesVisible: articles.filter(visible).length,
        feedVideos: feedVideos.length, feedVideosVisible: feedVideos.filter(visible).length,
        viewerVideos: all('[data-virtualized] video').length,
        postLinks: postLinks.length, postLinksVisible: postLinks.filter(visible).length,
        mainVideosPlaying: main ? [...main.querySelectorAll('video')].filter((v) => !v.paused && visible(v)).length : 0,
        searchVisible: search.some(visible),
        hiddenByScript: all('[data-antireel-hidden]').length,
      };
    })()`);
  }

  /** Checks that every selector in content.css is valid in this browser. */
  invalidCssSelectors(css) {
    return this.evaluate(`(() => {
      const selectors = ${JSON.stringify(cssSelectors(css))};
      const invalid = [];
      for (const selector of selectors) { try { document.querySelector(selector); } catch (e) { invalid.push(selector); } }
      return { checked: selectors.length, invalid };
    })()`);
  }
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'SKIP'}  ${name}${detail ? `  -- ${detail}` : ''}`);
}

/** Selectors from content.css, comments removed. */
function cssSelectors(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('{')
    .slice(0, -1)
    .map((chunk) => chunk.slice(chunk.lastIndexOf('}') + 1))
    .flatMap((list) => list.split(/,(?![^(]*\))/))
    .map((selector) => selector.trim())
    .filter(Boolean);
}

/**
 * Starts the browser with the DevTools protocol on a pipe.
 * profileDir null: a throwaway headless profile, deleted afterwards. Otherwise that profile, visible.
 */
async function launchBrowser({ profileDir = null } = {}) {
  const browserPath = BROWSER_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!browserPath) throw new Error(`${BROWSER_NAME} not found; set CHROME_PATH.`);
  const throwaway = !profileDir;
  const profile = profileDir || fs.mkdtempSync(path.join(os.tmpdir(), 'antireel-chrome-'));
  const args = [
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--mute-audio',
    '--lang=en-US',
    '--window-size=1366,900',
    'about:blank',
  ];
  if (throwaway) args.unshift('--headless=new');
  const browser = spawn(browserPath, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const cdp = new Cdp(browser.stdio[3], browser.stdio[4]);
  const close = async () => {
    await cdp.send('Browser.close').catch(() => undefined);
    await new Promise((resolve) => {
      browser.once('exit', resolve);
      setTimeout(resolve, 5000);
    });
    if (!throwaway) return;
    // Brave's ad-block service can hold files in the profile for a few seconds after exit.
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
        return;
      } catch (error) {
        await sleep(2000);
      }
    }
    console.log(`  (could not delete the throwaway profile ${profile}; delete it later)`);
  };
  // Headless browsers announce themselves in the user agent; present the normal one instead.
  const { userAgent } = await cdp.send('Browser.getVersion');
  return { cdp, close, userAgent: userAgent.replace('HeadlessChrome', 'Chrome') };
}

async function openPage(cdp, userAgent) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = new Page(cdp, sessionId);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Network.enable');
  if (userAgent) await page.send('Emulation.setUserAgentOverride', { userAgent });
  return page;
}

async function emulateIphone(page) {
  await page.send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
}

async function signedIn(cdp) {
  const { cookies } = await cdp.send('Storage.getCookies');
  return cookies.some((c) => c.name === 'sessionid' && /(^|\.)instagram\.com$/.test(c.domain) && c.value);
}

async function loadExtension(cdp) {
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: EXTENSION_DIR });
  return id;
}

// -------------------------------------------------------------------------------------------------
// Lane 1: extension, logged out
// -------------------------------------------------------------------------------------------------

const DNR_CASES = [
  [`${IG}/reels/`, `${IG}/`],
  [`${IG}/reels/C0ffee00000/?igsh=smoke`, `${IG}/p/C0ffee00000/`],
  [`${IG}/reel/C0ffee00001/`, `${IG}/p/C0ffee00001/`],
  [`${IG}/reels/audio/1234567890/`, `${IG}/`],
  [`${IG}/instagram/reels/`, `${IG}/instagram/`],
  [`${IG}/explore/reels/`, null],
];

/**
 * Hiding rules that need a signed-in phone session or a chat to see live, checked on synthetic
 * elements shaped like Instagram's (structure recorded on 2026-12-17) in a real Instagram page.
 */
async function syntheticDomChecks(page, prefix) {
  // For you (/?variant=home): in the app, a plain "/" opens Following with a fresh load.
  await page.goto(`${IG}/?variant=home`, 2000);
  await page.evaluate(`history.pushState({}, '', '/direct/t/1234567890/'); true`);
  await page.evaluate(`(() => {
    // Each reel's video sits in a frame box, but is sized by the item (as on Instagram, where the video
    // keeps the player's width when the frame is narrower).
    const item = (n, t) => '<div' + (t ? ' data-t="' + t + '"' : '') + ' style="height:600px;position:relative">' +
      '<div data-t="frame' + n + '" style="width:100%;height:400px;overflow:hidden">' +
      '<div style="position:absolute;left:0;top:0;width:100%;height:400px"><video muted playsinline style="width:100%;height:100%"></video></div></div>' +
      '<div data-t="col' + n + '"><div role="button" aria-label="Like">L</div><div role="button" aria-label="Comment">C</div>' +
      '<a data-t="audio' + n + '" href="/reels/audio/' + n + '11/"><img alt="" width="10" height="10"></a></div>' +
      '<a href="/reels/audio/' + n + '11/">Original audio</a></div>';
    const player = document.createElement('div');
    player.setAttribute('data-t', 'player');
    player.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:600px;overflow-y:scroll;z-index:2147483646;background:#000';
    // Instagram's player: the shared reel, then one block holding the reels after it.
    player.innerHTML = '<div>' + item(1, 'item1') + '<div data-t="rest">' + item(2) + item(3) + '</div></div>';
    document.body.appendChild(player);
    const chat = document.createElement('div');
    chat.setAttribute('data-t', 'chat');
    chat.innerHTML = '<div data-t="msg1"><video muted></video></div><div data-t="msg2"><video muted></video></div>';
    document.body.appendChild(chat);
    const bar = document.createElement('div');
    bar.setAttribute('data-t', 'bar');
    bar.style.cssText = 'display:flex';
    bar.innerHTML = '<div><a href="/">H</a></div><div data-t="reelsitem"><a href="/reels/">R</a><div></div></div><div><a href="/explore/">E</a></div>';
    document.body.appendChild(bar);
    const column = document.createElement('div');
    column.setAttribute('data-t', 'column');
    column.innerHTML = '<div role="button" aria-label="Like">L</div><a data-t="columnreels" href="/reels/">R</a>';
    document.body.appendChild(column);
    return true;
  })()`);
  await sleep(1500);
  const state = () => page.evaluate(`(() => {
    const q = (t) => document.querySelector('[data-t="' + t + '"]');
    const shown = (t) => { const e = q(t); return !!e && e.getClientRects().length > 0 && !e.closest('[data-antireel-hidden]'); };
    const p = q('player');
    return {
      item1: shown('item1'), col1: shown('col1'), audio1: shown('audio1'), rest: shown('rest'),
      // Content beyond the shared reel (desktop scrollbars shrink clientHeight, so compare with the reel).
      scrollable: p.scrollHeight > Math.max(p.clientHeight, q('item1').offsetHeight) + 1, later: shown('later'),
      msg2: shown('msg2'), reelsitem: shown('reelsitem'), bar: shown('bar'), column: shown('column'), columnreels: shown('columnreels'),
      like: [...q('column').querySelectorAll('[role="button"]')].every((b) => b.getClientRects().length > 0),
    };
  })()`);
  let s = await state();
  check(`${prefix}chat reel player: the shared reel stays with its buttons and sound link`, s.item1 && s.col1 && s.audio1, JSON.stringify({ item1: s.item1, col1: s.col1, audio1: s.audio1 }));
  check(`${prefix}chat reel player: the reels after it are hidden, nothing to scroll on to`, !s.rest && !s.scrollable, JSON.stringify({ rest: s.rest, scrollable: s.scrollable }));
  check(`${prefix}chat video messages are untouched`, s.msg2);
  check(`${prefix}menu item with an empty badge: hidden as a whole, the bar stays`, !s.reelsitem && s.bar);
  check(`${prefix}Reels link next to buttons: only the link is hidden`, !s.columnreels && s.column && s.like);
  await page.evaluate(`(() => { const d = document.createElement('div'); d.setAttribute('data-t', 'later'); d.innerHTML = '<video muted></video><a href="/reels/audio/9/">a</a>'; document.querySelector('[data-t="item1"]').parentElement.appendChild(d); return true; })()`);
  await sleep(1200);
  s = await state();
  check(`${prefix}chat reel player: reels that load later are hidden too`, !s.later);
  // Instagram narrows the frame to 9:16 of the height by changing its style, without adding elements
  // (in the app the frame then cuts off the buttons). AntiReel must widen it before it is painted, so
  // the frame is measured in the task right after the next frame is drawn.
  const AFTER_PAINT = `new Promise((done) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => done(); c.port2.postMessage(0); }))`;
  const frameState = (t, list) => `(() => { const f = document.querySelector('[data-t="${t}"]'); return { width: Math.round(f.getBoundingClientRect().width), full: Math.round(document.querySelector('${list}').getBoundingClientRect().width), marked: f.hasAttribute('data-antireel-widened') }; })()`;
  let f = await page.evaluate(`(async () => {
    document.querySelector('[data-t="frame1"]').style.width = '120px';
    await ${AFTER_PAINT};
    return ${frameState('frame1', '[data-t="item1"]')};
  })()`);
  check(`${prefix}chat reel player: a frame narrowed after it appears is already full width in the next painted frame`, f.marked && f.width >= f.full - 1, JSON.stringify(f));
  // A player holding only the shared reel (Instagram adds the next reels seconds later), its frame
  // narrow from the start: full width in the first painted frame.
  const solo = await page.evaluate(`(async () => {
    const solo = document.createElement('div');
    solo.setAttribute('data-t', 'solo');
    solo.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:600px;overflow-y:scroll;scrollbar-width:none;z-index:2147483647;background:#000';
    solo.innerHTML = '<div><div data-t="soloitem" style="height:600px;position:relative">' +
      '<div data-t="soloframe" style="width:120px;height:400px;overflow:hidden"><div style="position:absolute;left:0;top:0;width:100%;height:400px"><video muted playsinline style="width:100%;height:100%"></video></div></div>' +
      '<div role="button" aria-label="Like">L</div><a href="/reels/audio/77/">Original audio</a></div></div>';
    document.body.appendChild(solo);
    await ${AFTER_PAINT};
    const result = ${frameState('soloframe', '[data-t="soloitem"]')};
    solo.remove();
    return result;
  })()`);
  check(`${prefix}chat reel player with only the shared reel: its frame is full width in the first painted frame`, solo.marked && solo.width >= solo.full - 1, JSON.stringify(solo));
  const frame = () => page.evaluate(frameState('frame1', '[data-t="item1"]'));
  await page.evaluate(`history.pushState({}, '', '/?variant=home'); true`);
  await sleep(1200);
  s = await state();
  f = await frame();
  check(`${prefix}outside Messages the same structure is left alone`, s.rest && !f.marked && f.width === 120, JSON.stringify({ rest: s.rest, frame: f }));
  await page.evaluate(`document.querySelectorAll('[data-t="player"], [data-t="chat"], [data-t="bar"], [data-t="column"]').forEach((e) => e.remove()); true`);
}

async function loggedOutExtensionLane() {
  const { cdp, close, userAgent } = await launchBrowser();
  const css = fs.readFileSync(path.join(EXTENSION_DIR, 'content.css'), 'utf8');
  try {
    const { product } = await cdp.send('Browser.getVersion');
    console.log(`\n=== Lane 1: extension, logged out (${BROWSER_NAME} ${product}, throwaway profile) ===`);
    const id = await loadExtension(cdp);
    check(`extension loads (manifest.json + rules.json accepted by ${BROWSER_NAME})`, Boolean(id), `id ${id}`);
    const page = await openPage(cdp, userAgent);

    await page.goto(`${IG}/`);
    const cssCheck = await page.invalidCssSelectors(css);
    check(`every content.css selector is valid in ${BROWSER_NAME}`, cssCheck.invalid.length === 0, `${cssCheck.checked} selectors, invalid: ${JSON.stringify(cssCheck.invalid)}`);
    check('page hook active in the MAIN world', (await page.evaluate('typeof window.__antireelHistoryHook')) === 'boolean');

    for (const [from, to] of DNR_CASES) {
      await page.goto(from, 1500);
      const target = page.internalRedirectTarget(from);
      if (to) check(`rules.json: ${from.slice(IG.length)} -> ${to.slice(IG.length)} before any page loads`, target === to, target ? `internal redirect to ${target}` : 'no internal redirect seen');
      else check(`rules.json: ${from.slice(IG.length)} is not redirected (Instagram page, not a username)`, !target, target ? `redirected to ${target}` : 'not redirected');
    }

    // In-page layer, on whatever page Instagram shows logged-out visitors.
    await page.goto(`${IG}/`, 2000);
    await page.evaluate(`history.pushState({}, '', '/reels/C0ffee00002/'); true`);
    await sleep(3000);
    await page.waitForLoad();
    check('content.js: history.pushState into the Reels feed loads the post page instead', page.requested(`${IG}/p/C0ffee00002/`), await page.evaluate('location.pathname'));

    await page.goto(`${IG}/`, 2000);
    const before = await page.evaluate('location.href');
    page.documentRequests = [];
    await page.evaluate(`history.replaceState({}, '', '/reels/C0ffee00003/'); true`);
    await sleep(2500);
    const after = await page.evaluate('location.href');
    check("content.js: Instagram's stale replaceState to a Reels address is skipped without leaving the page", after === before && page.documentRequests.length === 0, after);

    await page.goto(`${IG}/`, 2000);
    const box = await page.evaluate(`(() => {
      const a = document.createElement('a');
      a.href = '/reels/C0ffee00004/';
      a.textContent = 'reel';
      a.style.cssText = 'position:fixed;left:10px;top:10px;z-index:2147483647;padding:20px;background:#fff;color:#000';
      document.body.appendChild(a);
      const r = a.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await page.clickAt(box.x, box.y);
    await sleep(3000);
    await page.waitForLoad();
    check('content.js: a click on a /reels/<id>/ link opens /p/<id>/', page.requested(`${IG}/p/C0ffee00004/`), await page.evaluate('location.pathname'));

    await syntheticDomChecks(page, 'content.js: ');
  } finally {
    await close();
  }
}

// -------------------------------------------------------------------------------------------------
// Lane 2: extension, signed in (opt-in)
// -------------------------------------------------------------------------------------------------

async function login() {
  fs.mkdirSync(TEST_PROFILE, { recursive: true });
  const { cdp, close } = await launchBrowser({ profileDir: TEST_PROFILE });
  try {
    const page = await openPage(cdp);
    await page.goto(`${IG}/`, 1000);
    if (await signedIn(cdp)) {
      console.log(`Already signed in to Instagram in ${TEST_PROFILE}.`);
      return;
    }
    console.log(`Sign in to Instagram in the ${BROWSER_NAME} window that just opened (profile: ${TEST_PROFILE}).`);
    console.log('Waiting up to 10 minutes; the window closes by itself once you are signed in.');
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      await sleep(3000);
      if (await signedIn(cdp)) {
        console.log('Signed in. Run again with --logged-in to include the signed-in lane.');
        await sleep(3000);
        return;
      }
    }
    throw new Error('not signed in after 10 minutes');
  } finally {
    await close();
  }
}

async function scrollToFeedReel(page) {
  for (let i = 0; i < 24; i++) {
    const found = await page.evaluate(`(() => {
      const video = [...document.querySelectorAll('article video')].find((v) => {
        const a = v.closest('a[href]');
        return a && /^\\/reels\\/[A-Za-z0-9_-]+\\/?$/.test(a.getAttribute('href'));
      });
      if (!video) { window.scrollBy(0, 900); return null; }
      video.scrollIntoView({ block: 'center' });
      return video.closest('a').getAttribute('href').split('/')[2];
    })()`);
    if (found) return found;
    await sleep(1500);
  }
  return null;
}

async function loggedInExtensionLane() {
  if (!fs.existsSync(TEST_PROFILE)) {
    check('signed-in lane (no test profile; run with --login first, not exercised)', null, TEST_PROFILE);
    return;
  }
  const { cdp, close } = await launchBrowser({ profileDir: TEST_PROFILE });
  try {
    const { product } = await cdp.send('Browser.getVersion');
    console.log(`\n=== Lane 2: extension, signed in (${BROWSER_NAME} ${product}, ${TEST_PROFILE}) ===`);
    if (!(await signedIn(cdp))) {
      check('signed-in lane (test profile is not signed in; run with --login, not exercised)', null);
      return;
    }
    await loadExtension(cdp);
    const page = await openPage(cdp);

    // Home feed: stories and feed untouched, Reels entry hidden, feed reels play inline.
    await page.goto(`${IG}/`, 5000);
    if ((await page.evaluate('location.pathname')).startsWith('/auth_platform/')) {
      check('signed-in lane (Instagram is asking the test account for a check; solve it in the window, not exercised)', null);
      return;
    }
    let m = await page.measure();
    check('home: the Reels menu entry is hidden, leaving no gap', m.reelsNav > 0 && m.reelsNavVisible === 0 && m.reelsNavGaps.length === 0, `${m.reelsNavVisible}/${m.reelsNav} visible, empty boxes left: ${JSON.stringify(m.reelsNavGaps)}`);
    check('home: the stories tray is shown', m.storyTrayVisible, `tray ${m.storyTray ? 'found' : 'missing'}`);
    check('home: feed posts are shown', m.articlesVisible > 0, `${m.articlesVisible}/${m.articles} posts visible`);
    const reelId = await scrollToFeedReel(page);
    if (reelId) {
      await sleep(4000);
      const playing = await page.evaluate(`(async () => {
        const v = [...document.querySelectorAll('article video')].find((x) => { const r = x.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 50; });
        if (!v) return 'no video in view';
        if (v.paused) { v.muted = true; await v.play().catch(() => undefined); }
        const t = v.currentTime;
        await new Promise((r) => setTimeout(r, 2500));
        return v.currentTime > t ? 'playing' : 'not advancing';
      })()`);
      check('home: a reel in the feed plays inline', playing === 'playing', playing);
      const where = await page.evaluate(`(() => { const a = document.querySelector('article a[href="/reels/${reelId}/"]'); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      page.documentRequests = [];
      await page.clickAt(where.x, where.y);
      await sleep(4000);
      await page.waitForLoad();
      await sleep(3000);
      m = await page.measure();
      check('clicking a feed reel opens only that reel (/p/<id>/)', m.path === `/p/${reelId}/`, m.path);
      check('...with no Reels feed behind it', m.viewerVideos === 0, `${m.viewerVideos} Reels-feed videos mounted`);
      await page.evaluate('window.scrollBy(0, 1200); true');
      await sleep(2500);
      check('...and scrolling does not move on to another reel', (await page.evaluate('location.pathname')) === `/p/${reelId}/`);
    } else {
      check('feed reel tests (no reel found in the first screens of the feed, not exercised)', null);
    }
    await sleep(PACE_MS);

    // A profile: Reels tab hidden, the others kept; a story highlight still plays.
    await page.goto(`${IG}/instagram/`, 5000);
    m = await page.measure();
    check('profile: the Reels tab is hidden', m.reelsTabs > 0 && m.reelsTabsVisible === 0, `${m.reelsTabsVisible}/${m.reelsTabs} visible, other tabs visible: ${m.otherTabsVisible}`);
    check('profile: the other tabs and the posts grid stay', m.otherTabsVisible >= 2 && m.postLinksVisible > 0, `${m.otherTabsVisible} tabs, ${m.postLinksVisible} posts visible`);
    const highlight = await page.evaluate(`(() => { const a = document.querySelector('a[href^="/stories/highlights/"]'); return a && a.getAttribute('href'); })()`);
    await sleep(PACE_MS);
    if (highlight) {
      await page.goto(`${IG}${highlight}`, 5000);
      // On the desktop site Instagram first asks "View as <you>? <owner> will be able to see that you
      // viewed their story." The script does not answer that for you; the question itself (or the
      // story, once answered) on an un-redirected /stories/ page is the check.
      const story = await page.evaluate(`({
        path: location.pathname,
        media: [...document.querySelectorAll('video, img')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 150 && r.height > 150; }).length,
        asks: [...document.querySelectorAll('[role="button"], button')].some((b) => /^view story$/i.test((b.textContent || '').trim())),
        fullReel: [...document.querySelectorAll('a[href]')].filter((a) => /watch full reel/i.test(a.textContent || '')).map((a) => a.getAttribute('href')),
      })`);
      check('stories: a story highlight opens untouched', story.path.startsWith('/stories/') && (story.media > 0 || story.asks),
        `${story.path}, ${story.media ? `${story.media} large media` : story.asks ? 'Instagram asks "View as …?" (not answered by the script)' : 'nothing shown'}`);
      // Informational: where "Watch full reel" leads (2026-12: /p/<id>/, a single reel). A Reels
      // address there would be caught by the click handler like any other.
      if (story.fullReel.length) console.log(`    "Watch full reel" links to ${story.fullReel.join(', ')}`);
      await sleep(PACE_MS);
    } else {
      check('stories (no highlight on @instagram, not exercised)', null);
    }

    // Typed Reels addresses (extension rules, signed in).
    await page.goto(`${IG}/instagram/reels/`, 3000);
    check('profile Reels tab address opens the profile', (await page.evaluate('location.pathname')) === '/instagram/');
    await sleep(PACE_MS);
    await page.goto(`${IG}/reels/`, 4000);
    m = await page.measure();
    check('/reels/ opens the home feed, no Reels feed mounted', m.path === '/' && m.viewerVideos === 0, `${m.path}, ${m.viewerVideos} Reels-feed videos`);
    await sleep(PACE_MS);

    // Explore: grid hidden, search kept and working.
    await page.goto(`${IG}/explore/`, 6000);
    m = await page.measure();
    check('Explore: the suggestions grid is hidden', m.postLinks > 0 && m.postLinksVisible === 0 && m.mainVideosPlaying === 0, `${m.postLinksVisible}/${m.postLinks} tiles visible, ${m.mainVideosPlaying} playing`);
    check('Explore: the search box stays', m.searchVisible);
    const typed = await page.evaluate(`(() => { const i = [...document.querySelectorAll('input')].find((x) => /search/i.test((x.getAttribute('aria-label') || '') + (x.placeholder || ''))); if (!i) return false; i.focus(); return true; })()`);
    if (typed) {
      await page.send('Input.insertText', { text: 'nasa' });
      await sleep(4000);
      const hit = await page.evaluate(`[...document.querySelectorAll('a[href="/nasa/"]')].some((a) => a.getClientRects().length > 0)`);
      check('Explore: searching shows results', hit === true, hit ? 'a result for "nasa" is visible' : 'no visible result');
    }
    await sleep(PACE_MS);

    // Phone-width layout (window narrowed only, same browser identity): bottom bar.
    await page.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 1, mobile: false });
    await page.goto(`${IG}/`, 5000);
    m = await page.measure();
    const bar = await page.evaluate(`['/', '/explore/', '/direct/inbox/'].filter((h) => [...document.querySelectorAll('a[href="' + h + '"]')].some((a) => a.getClientRects().length > 0 && a.getBoundingClientRect().top > innerHeight - 120))`);
    check('phone width: the Reels entry of the bottom bar is hidden, leaving no gap', m.reelsNav > 0 && m.reelsNavVisible === 0 && m.reelsNavGaps.length === 0, `${m.reelsNavVisible}/${m.reelsNav} visible, empty boxes left: ${JSON.stringify(m.reelsNavGaps)}`);
    check('phone width: Home, Search and Messages stay in the bottom bar', bar.length === 3, JSON.stringify(bar));
    await page.send('Emulation.clearDeviceMetricsOverride');
  } finally {
    await close();
  }
}

// -------------------------------------------------------------------------------------------------
// Lane 3: the phone app's injected bundle
// -------------------------------------------------------------------------------------------------

/**
 * The app's full-screen player /reels/<id>/ (structure recorded on 2026-12-19 on the phone site: one
 * scrolling list of reels starting at the requested one, a "For you" menu above it, comments in a
 * dialog outside the main area), built from synthetic elements on that address.
 */
async function appPlayerChecks(page) {
  await page.goto(`${IG}/reels/C0ffee00009/`, 2000);
  const here = await page.evaluate('location.pathname');
  if (here !== '/reels/C0ffee00009/') {
    check(`full-screen player (logged out, Instagram moved /reels/<id>/ to ${here}; not exercised)`, null);
    return;
  }
  await page.evaluate(`(() => {
    const item = (n) => '<div data-t="pitem' + n + '" style="height:600px;position:relative">' +
      '<video muted playsinline style="width:100%;height:480px;display:block"></video>' +
      '<div role="button" aria-label="Like" data-t="plike' + n + '">L</div>' +
      '<div role="button" aria-haspopup="menu" data-t="pmore' + n + '">More</div>' +
      '<a href="/reels/audio/' + n + '22/">Original audio</a></div>';
    const main = document.createElement('main');
    main.setAttribute('data-t', 'pmain');
    main.innerHTML = '<div><div role="button" aria-haspopup="menu" data-t="foryou">For you</div></div>' +
      '<div data-t="plist" style="position:fixed;left:0;top:0;width:300px;height:600px;overflow-y:scroll;z-index:2147483645;background:#000">' +
      item(1) + item(2) + item(3) + '</div>';
    document.body.prepend(main);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-t', 'pdialog');
    dialog.style.cssText = 'position:fixed;left:0;top:300px;width:300px;height:200px;overflow-y:scroll;z-index:2147483647;background:#fff';
    dialog.innerHTML = '<div style="height:1000px">comments</div>';
    document.body.appendChild(dialog);
    // Not recognised as a player (no sound link), but holding a video: the scroll safety net.
    const loose = document.createElement('div');
    loose.setAttribute('data-t', 'ploose');
    loose.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:200px;overflow-y:scroll;z-index:2147483646';
    loose.innerHTML = '<div style="height:1000px"><video muted></video></div>';
    document.body.appendChild(loose);
    return true;
  })()`);
  await sleep(1500);
  const s = await page.evaluate(`(async () => {
    const q = (t) => document.querySelector('[data-t="' + t + '"]');
    const shown = (t) => { const e = q(t); return !!e && e.getClientRects().length > 0 && !e.closest('[data-antireel-hidden]'); };
    const list = q('plist');
    const result = {
      item1: shown('pitem1'), like1: shown('plike1'), more1: shown('pmore1'), item2: shown('pitem2'), item3: shown('pitem3'),
      foryou: shown('foryou'), scrollable: list.scrollHeight > list.clientHeight + 1,
    };
    q('ploose').scrollTop = 300;
    q('pdialog').scrollTop = 300;
    await new Promise((done) => setTimeout(done, 400));
    result.loose = q('ploose').scrollTop;
    result.dialog = q('pdialog').scrollTop;
    return result;
  })()`);
  check('full-screen player: the reel stays with its buttons (its own menu too)', s.item1 && s.like1 && s.more1, JSON.stringify(s));
  check('full-screen player: the reels after it are hidden, nothing to scroll on to', !s.item2 && !s.item3 && !s.scrollable, JSON.stringify(s));
  check('full-screen player: the "For you" menu (switching to another feed of reels) is hidden', !s.foryou);
  check('full-screen player: a box holding a video snaps back when scrolled (safety net)', s.loose === 0, `scrollTop ${s.loose}`);
  check('full-screen player: the comments sheet scrolls as usual', s.dialog === 300, `scrollTop ${s.dialog}`);
}

/** Synthetic feed posts with a sound button that toggles the video's sound, as Instagram's does. */
const FEED_POSTS = `((ids) => {
  const feed = document.createElement('div');
  feed.setAttribute('data-t', 'feed');
  feed.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:1100px;z-index:2147483647;background:#fff';
  for (const id of ids) {
    const post = document.createElement('article');
    post.setAttribute('data-t', id);
    post.innerHTML = '<div style="position:relative;width:300px;height:250px">' +
      '<video data-t="' + id + 'v" muted playsinline style="width:300px;height:250px;display:block"></video>' +
      '<div role="button" aria-label="Toggle audio" data-t="' + id + 'b" style="position:absolute;right:4px;bottom:4px;width:40px;height:40px;background:#333"></div></div>' +
      '<a href="/reels/audio/5/">Original audio</a> <a href="/someone.smoke/reel/' + id + 'REEL/">2d</a>';
    const video = post.querySelector('video');
    post.querySelector('[role="button"]').addEventListener('click', () => { video.muted = !video.muted; });
    feed.appendChild(post);
  }
  document.body.appendChild(feed);
  window.__playPost = async (id) => {
    const video = document.querySelector('[data-t="' + id + 'v"]');
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 16;
    canvas.getContext('2d').fillRect(0, 0, 16, 16);
    video.srcObject = canvas.captureStream(5);
    await video.play();
    await new Promise((done) => setTimeout(done, 500));
    return video.muted;
  };
  return true;
})`;

/** Synthetic home-feed posts: one from an account you follow, suggested ones, and video posts. */
const SUGGESTED_POSTS = `(() => {
  const feed = document.createElement('div');
  feed.setAttribute('data-t', 'sugg');
  feed.style.cssText = 'position:fixed;left:0;top:0;width:300px;z-index:2147483647;background:#fff';
  const make = (id, inner) => {
    const post = document.createElement('article');
    post.setAttribute('data-t', id);
    post.innerHTML = inner;
    feed.appendChild(post);
  };
  make('own', '<div><a href="/friend.smoke/">friend.smoke</a></div><div style="height:60px">photo</div>');
  make('label', '<div><a href="/stranger.smoke/">stranger.smoke</a><div><span>Suggested for you</span></div></div><div style="height:60px">photo</div>');
  make('follow', '<div><a href="/stranger2.smoke/">stranger2.smoke</a><div role="button" tabindex="0"><div>Follow</div></div></div><div style="height:60px">photo</div>');
  make('caption', '<div><a href="/friend.smoke/">friend.smoke</a></div><div style="height:60px">photo</div><span>Suggested for you: my five favourite spots</span>');
  document.body.appendChild(feed);
  return true;
})()`;

const SHOWN_POSTS = `new Promise((done) => setTimeout(() => {
  // Suggested posts are folded to a hairline (not removed), so Instagram's feed keeps its layout.
  const shown = (id) => { const el = document.querySelector('[data-t="' + id + '"]'); return getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().height > 2; };
  done({ own: shown('own'), label: shown('label'), follow: shown('follow'), caption: shown('caption') });
  document.querySelector('[data-t="sugg"]').remove();
}, 700))`;

/** Synthetic video posts; window.__startPost(id) starts one as Instagram does (play(), no tap). */
const VIDEO_POSTS = `((ids) => {
  const feed = document.createElement('div');
  feed.setAttribute('data-t', 'vfeed');
  feed.style.cssText = 'position:fixed;left:0;top:0;width:300px;z-index:2147483647;background:#fff';
  for (const id of ids) {
    const post = document.createElement('article');
    post.setAttribute('data-t', id);
    post.innerHTML = '<div style="height:200px"><video data-t="' + id + 'v" muted playsinline style="width:300px;height:200px;display:block"></video></div>';
    feed.appendChild(post);
  }
  document.body.appendChild(feed);
  window.__startPost = async (id) => {
    const video = document.querySelector('[data-t="' + id + 'v"]');
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 16;
    canvas.getContext('2d').fillRect(0, 0, 16, 16);
    video.srcObject = canvas.captureStream(5);
    try {
      await video.play();
    } catch (e) {
      // paused before it began
    }
    await new Promise((done) => setTimeout(done, 500));
    return video.paused;
  };
  return true;
})`;

/** App: the home feed opens on Following, hides suggested posts and does not start its videos. */
async function appFeedChecks(page) {
  await page.goto(`${IG}/p/C0ffee00008/`, 1000);
  await page.evaluate(`sessionStorage.removeItem('antireel:following'); true`);
  await page.goto(`${IG}/`, 3000);
  check('home feed: a load of / opens Following instead (/?variant=following, For you one tap away)', page.documentRequests.some((r) => r.url === `${IG}/?variant=following`), await page.evaluate('location.pathname + location.search'));

  await page.goto(`${IG}/?variant=following`, 2000);
  await page.evaluate(SUGGESTED_POSTS);
  const feed = await page.evaluate(SHOWN_POSTS);
  check("home feed: suggested posts from accounts you don't follow are hidden (their label or a Follow button)", !feed.label && !feed.follow, JSON.stringify(feed));
  check('home feed: posts from accounts you follow stay, also one whose caption says "Suggested for you"', feed.own && feed.caption, JSON.stringify(feed));

  await page.evaluate(`${VIDEO_POSTS}(['va', 'vb'])`);
  const started = await page.evaluate(`__startPost('va')`);
  const center = await page.evaluate(`(() => { const r = document.querySelector('[data-t="vbv"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.clickAt(center[0], center[1]);
  const tapped = await page.evaluate(`__startPost('vb')`);
  check("home feed: a video Instagram starts on its own is paused at once (a still frame)", started === true);
  check('home feed: a video you tap plays', tapped === false);
  await page.evaluate(`document.querySelector('[data-t="vfeed"]').remove(); true`);

  await page.goto(`${IG}/p/C0ffee00008/`, 2000);
  await page.evaluate(SUGGESTED_POSTS);
  const post = await page.evaluate(SHOWN_POSTS);
  await page.evaluate(`${VIDEO_POSTS}(['vc'])`);
  const elsewhere = await page.evaluate(`__startPost('vc')`);
  check('other pages: no post is hidden and videos start as usual', post.label && post.follow && post.own && elsewhere === false, JSON.stringify({ post, paused: elsewhere }));
  await page.evaluate(`document.querySelector('[data-t="vfeed"]').remove(); true`);
}

/** App: once you turn a video's sound on, the videos that start after it play with sound too. */
async function appSoundChecks(page) {
  // A post page: the home feed's own videos no longer start without a tap (appFeedChecks).
  await page.goto(`${IG}/p/C0ffee00008/`, 2000);
  await page.evaluate(`${FEED_POSTS}(['sa', 'sb', 'sc', 'sd']) && sessionStorage.removeItem('antireel:sound') === undefined`);
  const center = (id) => page.evaluate(`(() => { const r = document.querySelector('[data-t="${id}"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const setting = () => page.evaluate(`sessionStorage.getItem('antireel:sound')`);
  const muted = (id) => page.evaluate(`document.querySelector('[data-t="${id}v"]').muted`);

  const firstStartsMuted = await page.evaluate(`__playPost('sa')`);
  const [ax, ay] = await center('sab');
  await page.clickAt(ax, ay);
  await sleep(500);
  const afterTap = { sa: await muted('sa'), setting: await setting() };
  const sbMuted = await page.evaluate(`__playPost('sb')`);
  check('sound: videos start muted until you turn the sound on', firstStartsMuted === true);
  check('sound: your tap on a sound button turns the sound on for the videos after it', afterTap.sa === false && afterTap.setting === 'on' && sbMuted === false, JSON.stringify({ afterTap, sbMuted }));

  await sleep(1200);
  const [bx, by] = await center('sbb');
  await page.clickAt(bx, by);
  await sleep(500);
  const scMuted = await page.evaluate(`__playPost('sc')`);
  check('sound: muting one again keeps the videos after it muted', (await muted('sb')) === true && (await setting()) === null && scMuted === true, JSON.stringify({ scMuted }));

  await page.evaluate(`window.dispatchEvent(new Event('antireel:soundon')); true`);
  await sleep(600);
  check("sound: the app's volume buttons (antireel:soundon) turn the playing video's sound on", (await muted('sc')) === false && (await setting()) === 'on');

  // A chat's reel player: its speaker is a small button laid over the video, outside the video's box
  // (recorded 2026-12-19). AntiReel presses it, so Instagram's icon matches the sound.
  const speaker = await page.evaluate(`(async () => {
    const player = document.createElement('div');
    player.setAttribute('data-t', 'chatplayer');
    player.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:500px;z-index:2147483647;background:#000';
    player.innerHTML = '<div><div><video data-t="cpv" muted playsinline style="width:300px;height:500px;display:block"></video></div></div>' +
      '<div role="button" data-t="cps" style="position:absolute;right:8px;top:8px;width:32px;height:32px"><svg aria-label="Audio is muted" width="24" height="24"></svg></div>';
    document.body.appendChild(player);
    const video = player.querySelector('video');
    const icon = player.querySelector('svg');
    player.querySelector('[role="button"]').addEventListener('click', () => {
      video.muted = !video.muted;
      icon.setAttribute('aria-label', video.muted ? 'Audio is muted' : 'Audio is playing');
    });
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 16;
    canvas.getContext('2d').fillRect(0, 0, 16, 16);
    video.srcObject = canvas.captureStream(5);
    await video.play();
    await new Promise((done) => setTimeout(done, 600));
    const result = { muted: video.muted, icon: icon.getAttribute('aria-label') };
    player.remove();
    return result;
  })()`);
  check("sound: a chat player's speaker button is pressed, so Instagram's icon matches the sound", speaker.muted === false && speaker.icon === 'Audio is playing', JSON.stringify(speaker));
  await page.evaluate(`document.querySelector('[data-t="feed"]').remove(); sessionStorage.removeItem('antireel:sound'); true`);
}

/** App: a tap on a reel's video in a post opens it full screen; a double tap stays Instagram's like. */
async function appTapChecks(page) {
  await page.goto(`${IG}/?variant=following`, 2000);
  await page.evaluate(`${FEED_POSTS}(['ta'])`);
  const tap = (t) => `(() => {
    const el = document.querySelector('[data-t="${t}"]');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    return true;
  })()`;
  await page.evaluate(tap('tab'));
  await page.evaluate(tap('tav'));
  await sleep(120);
  await page.evaluate(tap('tav'));
  await sleep(1000);
  check('tap: the sound button and a double tap on a reel leave the page alone', !page.requested(`${IG}/reels/taREEL/`) && (await page.evaluate('location.pathname + location.search')) === '/?variant=following');
  await page.evaluate(tap('tav'));
  await sleep(1500);
  await page.waitForLoad();
  check('tap: a tap on a reel in a post opens it full screen', page.requested(`${IG}/reels/taREEL/`), await page.evaluate('location.pathname'));
}

/**
 * The phone app's injected script (mobile-app/src/blocker/blockerScript.generated.ts), without the
 * extension: registered with Page.addScriptToEvaluateOnNewDocument, i.e. in the page's own world at
 * document start, like the WebView's WKUserScript. iPhone user agent and screen size are emulated.
 * This approximates the app's WebView in Chrome; it is not WebKit and not a device.
 */
async function appBundleLane() {
  const { buildScript } = require('./build-app-blocker.js');
  const { cdp, close } = await launchBrowser();
  try {
    console.log('\n=== Lane 3: app blocker bundle (iPhone emulation, injected at document start, no extension, logged out) ===');
    const page = await openPage(cdp);
    await emulateIphone(page);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: buildScript() });

    await page.goto(`${IG}/?variant=following`);
    const style = await page.evaluate(`(() => { const s = document.querySelector('style[data-antireel]'); return s && s.sheet ? s.sheet.cssRules.length : -1; })()`);
    check("injected <style> is accepted by Instagram's page (not blocked by its CSP)", style > 0, `${style} CSS rules active`);
    check('page hook active', (await page.evaluate('typeof window.__antireelHistoryHook')) === 'boolean');
    const bar = await page.measure();
    if (bar.reelsNav > 0) {
      check("logged-out bottom bar: the Reels entry is hidden, leaving no gap", bar.reelsNavVisible === 0 && bar.reelsNavGaps.length === 0, `${bar.reelsNavVisible}/${bar.reelsNav} visible, empty boxes left: ${JSON.stringify(bar.reelsNavGaps)}`);
    } else {
      check('logged-out bottom bar (no Reels entry served, not exercised)', null);
    }

    // In the app a reel opens in Instagram's full-screen player, locked to that reel.
    await page.goto(`${IG}/reels/C0ffee00005/`, 2000);
    check('directly loaded /reels/<id>/ stays (the full-screen player of that reel)', !page.requested(`${IG}/p/C0ffee00005/`) && !page.requested(`${IG}/`), await page.evaluate('location.pathname'));

    for (const [path, label] of [['/reel/C0ffee00007/', '/reel/<id>/'], ['/someone.smoke/reel/C0ffee00007/', '/<user>/reel/<id>/']]) {
      await page.goto(`${IG}${path}`, 2000);
      check(`directly loaded ${label} opens /reels/<id>/ at document start`, page.requested(`${IG}/reels/C0ffee00007/`), await page.evaluate('location.pathname'));
    }

    await page.goto(`${IG}/reels/`, 2000);
    check('directly loaded /reels/ is replaced by the home feed', page.requested(`${IG}/`), await page.evaluate('location.pathname'));

    await page.goto(`${IG}/?variant=following`, 2000);
    await page.evaluate(`history.pushState({}, '', '/reels/C0ffee00006/'); true`);
    await sleep(3000);
    await page.waitForLoad();
    check('history.pushState into a reel loads its full-screen player fresh', page.requested(`${IG}/reels/C0ffee00006/`), await page.evaluate('location.pathname'));

    await syntheticDomChecks(page, '');
    await appPlayerChecks(page);
    await appFeedChecks(page);
    await appSoundChecks(page);
    await appTapChecks(page);

    await page.goto('https://example.com/', 1000);
    const untouched = await page.evaluate(`typeof window.__antireelActive === 'undefined' && typeof window.__antireelHistoryHook === 'undefined' && !document.querySelector('style[data-antireel]')`);
    check('non-Instagram page: script exits at its host check', untouched === true);
  } finally {
    await close();
  }
}

async function main() {
  if (LOGIN) {
    await login();
    return;
  }
  // Chrome writes its compiled rules into chrome-extension/_metadata when loading unpacked.
  const metadataDir = path.join(EXTENSION_DIR, '_metadata');
  const hadMetadata = fs.existsSync(metadataDir);
  try {
    await loggedOutExtensionLane();
    if (LOGGED_IN) await loggedInExtensionLane();
  } finally {
    if (!hadMetadata) fs.rmSync(metadataDir, { recursive: true, force: true });
  }
  await appBundleLane();

  const failed = results.filter((r) => r.ok === false).length;
  const passed = results.filter((r) => r.ok === true).length;
  const skipped = results.filter((r) => r.ok === null).length;
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} not exercised`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
