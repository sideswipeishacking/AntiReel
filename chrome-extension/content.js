/*
 * AntiReel - Instagram Reels blocker core.
 *
 * This one file is used by both deliverables:
 *   - Chrome extension: isolated-world content script at document_start (see manifest.json).
 *     page-hook.js runs in the page's MAIN world and reports history.pushState/replaceState
 *     calls to this script through DOM events.
 *   - iPhone/Android app: scripts/build-app-blocker.js bundles page-hook.js + this file + content.css
 *     into mobile-app/src/blocker/blockerScript.generated.ts, which the app WebView injects as the
 *     page starts loading (iOS: at document start, main frame only).
 *
 * Under Node (test.js) there is no window/document: the file only exports its pure URL helpers.
 *
 * What it does on Instagram:
 *   - the Reels feed (/reels/, /reels/<id>/, /reels/audio/...) never opens: /reels/<id>/ becomes the
 *     reel's post page /p/<id>/ (one reel with its comments, nothing to scroll on to), everything else
 *     under /reels/ the home feed. /reel/<id>/ goes to /p/<id>/ as well, because on the desktop site
 *     Instagram answers /reel/<id>/ with a redirect into the Reels feed;
 *   - a profile's Reels tab (/<user>/reels/) becomes the profile (/<user>/), and the tab is hidden;
 *   - the Reels entry of the side menu and the bottom bar is hidden;
 *   - on Explore (/explore/ exactly) the suggestions grid is hidden while search keeps working;
 *   - stories, the home feed (its reels play inline), posts, /<user>/reel/<id>/ pages and messages are
 *     untouched.
 *
 * Constraints: no network access, no eval, no innerHTML, and nothing outside instagram.com /
 * www.instagram.com / m.instagram.com is ever touched.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------------------------
  // Pure URL helpers (unit-tested by test.js against the same cases as rules.json and the app).
  // ---------------------------------------------------------------------------------------------

  var REEL_HOSTS = ['instagram.com', 'www.instagram.com', 'm.instagram.com'];
  var REELS_ROOT_PATH = /^\/reels\/?$/;
  var REELS_DEEP_PATH = /^\/reels\/(?:audio(?:\/.*)?|[^/]+\/.+)$/;
  var REELS_VIEWER_PATH = /^\/reels\/([A-Za-z0-9_-]+)\/?$/;
  var BARE_REEL_PATH = /^\/reel\/([A-Za-z0-9_-]+)\/?$/;
  var PROFILE_REELS_PATH = /^\/([A-Za-z0-9._]+)\/reels\/?$/;
  /** First path segments that are Instagram pages, not usernames (kept in sync with rules.json rule 5). */
  var RESERVED_SEGMENTS = ['accounts', 'direct', 'explore', 'p', 'stories', 'tv'];

  function parseUrl(input, base) {
    if (input === null || input === undefined || input === '') return null;
    try {
      return base ? new URL(String(input), base) : new URL(String(input));
    } catch (e) {
      return null;
    }
  }

  function isReelHost(hostname) {
    return REEL_HOSTS.indexOf(String(hostname || '').toLowerCase()) !== -1;
  }

  /**
   * Classifies a URL as a Reels route on an Instagram host, or returns null.
   *   /reels, /reels/                    -> { kind: 'feed',        target: https://<host>/ }
   *   /reels/audio/..., /reels/<x>/<more> -> { kind: 'feed',        target: https://<host>/ }
   *   /reels/<id>/, /reel/<id>/          -> { kind: 'viewer',      target: https://<host>/p/<id>/ }
   *   /<user>/reels/                     -> { kind: 'profile-tab', target: https://<host>/<user>/ }
   * The host is kept, http is upgraded to https, and the query string and fragment are dropped.
   * Posts (/p/<id>/, /<user>/p/<id>/) and /<user>/reel/<id>/ are not Reels routes: they show one reel.
   */
  function classifyReelUrl(input, base) {
    var url = parseUrl(input, base);
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
    if (!isReelHost(url.hostname)) return null;
    var origin = 'https://' + url.hostname.toLowerCase();
    var path = url.pathname;
    if (REELS_ROOT_PATH.test(path) || REELS_DEEP_PATH.test(path)) {
      return { kind: 'feed', target: origin + '/' };
    }
    var match = REELS_VIEWER_PATH.exec(path) || BARE_REEL_PATH.exec(path);
    if (match) {
      return { kind: 'viewer', reelId: match[1], target: origin + '/p/' + match[1] + '/' };
    }
    match = PROFILE_REELS_PATH.exec(path);
    if (match && RESERVED_SEGMENTS.indexOf(match[1]) === -1) {
      return { kind: 'profile-tab', target: origin + '/' + match[1] + '/' };
    }
    return null;
  }

  /** Returns the URL a Reels route should be sent to, or null if the URL is not a Reels route. */
  function getReelRedirect(input, base) {
    var result = classifyReelUrl(input, base);
    return result ? result.target : null;
  }

  var api = {
    REEL_HOSTS: REEL_HOSTS.slice(),
    RESERVED_SEGMENTS: RESERVED_SEGMENTS.slice(),
    isReelHost: isReelHost,
    classifyReelUrl: classifyReelUrl,
    getReelRedirect: getReelRedirect
  };

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    if (typeof module === 'object' && module && module.exports) module.exports = api;
    return;
  }

  start(window, document);

  // ---------------------------------------------------------------------------------------------
  // Browser runtime
  // ---------------------------------------------------------------------------------------------

  function start(win, doc) {
    var loc = win.location;
    if (!isReelHost(loc.hostname)) return; // never act on anything but Instagram
    if (win.__antireelActive) return; // already running in this document
    win.__antireelActive = true;

    var ATTR_HIDDEN = 'data-antireel-hidden';
    var ATTR_ROUTE = 'data-antireel-route';
    var ATTR_PAUSED = 'data-antireel-paused';
    var ATTR_WIDENED = 'data-antireel-widened';
    var SCAN_THROTTLE_MS = 250;
    var REDIRECT_GUARD_MS = 3000;
    // Set only by the app bundle; the Chrome extension ships content.css through the manifest.
    /* global ANTIREEL_INJECT_CSS */
    var injectedCss = typeof ANTIREEL_INJECT_CSS === 'string' ? ANTIREEL_INJECT_CSS : '';

    // Instagram's class names are generated and change with every release, so nothing below names a
    // class: only landmarks, roles, link targets and form fields.
    var MAIN = 'main, [role="main"]';
    // How far up a menu link the "slot" (the menu item as a whole) may be.
    var MAX_SLOT_DEPTH = 6;
    // Anything a menu item's wrapper may not hold besides the link itself: the climb stops there.
    var SLOT_STOP = 'a[href], button, [role="button"], [role="link"], [tabindex], input, textarea, select, ' +
      'video, audio, img, svg, article, [role="article"]';
    // Every reel has a link to its sound's page; a player item holding one is a reel.
    var REEL_ITEM_MARK = 'a[href^="/reels/audio/"]';

    // ----- Redirects --------------------------------------------------------------------------

    var redirectGuardUntil = 0;

    function go(target, replace) {
      var now = Date.now();
      if (now < redirectGuardUntil) return;
      redirectGuardUntil = now + REDIRECT_GUARD_MS;
      try {
        if (replace) loc.replace(target);
        else loc.assign(target);
      } catch (e) {
        redirectGuardUntil = 0;
      }
    }

    /**
     * mode 'current': the Reels URL is already the document/history entry -> replace it.
     * mode 'pending': a navigation to it has not committed yet -> navigate with a new entry.
     */
    function redirectIfReels(href, mode) {
      var result = classifyReelUrl(href, loc.href);
      if (!result) return false;
      go(result.target, mode === 'current');
      return true;
    }

    function checkCurrentLocation() {
      redirectIfReels(loc.href, 'current');
    }

    function onRouteChange() {
      checkCurrentLocation();
      scheduleScan();
    }

    function findAnchor(event) {
      var path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      for (var i = 0; i < path.length; i++) {
        var node = path[i];
        if (node && node.nodeType === 1 && node.tagName === 'A' && node.hasAttribute('href')) return node;
      }
      var target = event.target;
      return target && target.closest ? target.closest('a[href]') : null;
    }

    // ----- Hiding ---------------------------------------------------------------------------------

    function hide(el) {
      if (!el.hasAttribute(ATTR_HIDDEN)) el.setAttribute(ATTR_HIDDEN, '');
      if (el.style.getPropertyValue('display') !== 'none') el.style.setProperty('display', 'none', 'important');
    }

    function unhide(el) {
      el.removeAttribute(ATTR_HIDDEN);
      if (el.style.getPropertyValue('display') === 'none' && el.style.getPropertyPriority('display') === 'important') {
        el.style.removeProperty('display');
      }
    }

    function each(selector, fn, root) {
      var nodes = (root || doc).querySelectorAll(selector);
      for (var i = 0; i < nodes.length; i++) fn(nodes[i]);
    }

    /** True when everything in parent that could be seen or used lies inside el. */
    function holdsOnly(parent, el) {
      var found = parent.querySelectorAll(SLOT_STOP);
      for (var i = 0; i < found.length; i++) {
        if (!el.contains(found[i])) return false;
      }
      return true;
    }

    /**
     * The menu item around a link: climbs the wrappers that hold nothing else, so hiding the item
     * leaves no empty gap in the side menu or the bottom bar. A wrapper may hold empty elements next
     * to the link (Instagram's logged-out bottom bar puts an empty badge there), but no other link,
     * button, image, icon, media, form field or post: the climb stops at the bar, menu or column that
     * holds the other controls.
     */
    function slotOf(anchor) {
      var el = anchor;
      for (var i = 0; i < MAX_SLOT_DEPTH; i++) {
        var parent = el.parentElement;
        if (!parent || parent === doc.body || parent === doc.documentElement) break;
        if (parent.matches('nav, ' + MAIN + ', [role="tablist"], [role="navigation"]')) break;
        if (!holdsOnly(parent, el)) break;
        el = parent;
      }
      return el;
    }

    function isTabLink(anchor) {
      return anchor.getAttribute('role') === 'tab' || !!anchor.closest('[role="tablist"]');
    }

    /** True while the Explore page (not search results, tags or places) is shown. */
    function onExploreGrid() {
      return /^\/explore\/?$/.test(loc.pathname);
    }

    /**
     * The suggestions grid of the Explore page: every child of the page's column that holds post or
     * reel links and no search field. Search results replace the grid inside the field's own block,
     * so typing a search keeps working.
     */
    function exploreGridBlocks() {
      var blocks = [];
      var main = doc.querySelector(MAIN);
      if (!main) return blocks;
      var links = main.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]');
      var seen = new Set();
      for (var i = 0; i < links.length; i++) {
        // Walk up to the highest ancestor inside <main> that still holds no input.
        var el = links[i];
        while (el.parentElement && el.parentElement !== main && !el.parentElement.querySelector('input, textarea')) {
          el = el.parentElement;
        }
        if (!seen.has(el) && !el.querySelector('input, textarea')) {
          seen.add(el);
          blocks.push(el);
        }
      }
      return blocks;
    }

    /** True on the Messages pages. */
    function onDirect() {
      return /^\/direct\//.test(loc.pathname);
    }

    // Rescans at once when a watched chat-player box changes size. The browser reports that after
    // layout and before painting, so a change made in the scan is on screen in the same frame. No
    // polling: only boxes of a chat's reel player are watched.
    var sizeObserver = typeof win.ResizeObserver === 'function' ?
      new win.ResizeObserver(function () { runScanNow(); }) : null;
    var watched = [];

    function watchSize(el) {
      if (!sizeObserver || watched.indexOf(el) !== -1) return;
      watched.push(el);
      sizeObserver.observe(el);
    }

    function unwatchSize(el) {
      var i = watched.indexOf(el);
      if (i === -1) return;
      watched.splice(i, 1);
      sizeObserver.unobserve(el);
    }

    function forgetDetached() {
      if (!sizeObserver) return;
      watched = watched.filter(function (el) {
        if (el.isConnected) return true;
        sizeObserver.unobserve(el);
        return false;
      });
    }

    /**
     * On phones, Instagram opens a reel shared in a chat in a full-screen player that keeps the chat's
     * address and, on scrolling, goes on to more reels: the Reels feed under another address, which no
     * redirect can see. The shared reel is the player's first item. Returns each player's list, the
     * shared reel and every later item, so hiding those leaves the shared reel (with its sound, like,
     * comment and share buttons) and nothing to scroll on to. A list counts as a player only when its
     * first item is a reel, so a chat's own video messages are never touched.
     */
    function directPlayers() {
      var players = [];
      if (!onDirect()) return players;
      var lists = [];
      each('video', function (video) {
        // The item is the highest ancestor holding this one video; its parent holds the other items.
        var item = video;
        while (item.parentElement && item.parentElement !== doc.body &&
          item.parentElement.querySelectorAll('video').length === 1) {
          item = item.parentElement;
        }
        var list = item.parentElement;
        if (list && list !== doc.body && lists.indexOf(list) === -1) lists.push(list);
      });
      for (var i = 0; i < lists.length; i++) {
        // Instagram nests the later reels in blocks of their own, so every later child holding a
        // video counts, whatever it holds.
        var items = [];
        for (var child = lists[i].firstElementChild; child; child = child.nextElementSibling) {
          if (child.querySelector('video')) items.push(child);
        }
        if (items.length < 2) continue;
        if (items[0].querySelectorAll('video').length !== 1 || !items[0].querySelector(REEL_ITEM_MARK)) continue;
        players.push({ list: lists[i], shared: items[0], extras: items.slice(1) });
      }
      return players;
    }

    function scrolls(el) {
      var overflow = win.getComputedStyle ? win.getComputedStyle(el).overflowY : '';
      return overflow === 'scroll' || overflow === 'auto';
    }

    /**
     * Instagram sizes a chat reel player's frame to 9:16 of the available height, while the video and
     * its buttons span the player's full width. When the player is wider than 9:16 (in the app, its
     * toolbar and Instagram's reply bar take height), the frame cuts off the right side: a black
     * stripe over the sound, like, comment and share buttons. Adds to `widen` every box between a
     * reel's video and the player that is narrower than the video (or was widened before);
     * content.css makes those at least as wide as their parent.
     *
     * Nothing here waits for the reels after the shared one (Instagram loads those seconds later), and
     * it all happens before the frame is painted: a scan runs at once when a video or a reel's sound
     * link is added on a Messages page, and when a watched box changes size (Instagram sizes the frame
     * after the player appears, and again when the keyboard opens or the phone turns, without adding
     * elements). A video counts only when it spans the player and sits with a reel's sound link, so a
     * chat's own video messages are never widened.
     */
    function reelFrames(widen) {
      if (!onDirect()) return;
      each('video', function (video) {
        if (video.closest('[' + ATTR_HIDDEN + ']')) return;
        // The boxes holding only this video, up to the player's scrolling list (or the page).
        var chain = [];
        for (var el = video.parentElement; el && el !== doc.body && el !== doc.documentElement &&
          el.querySelectorAll('video').length === 1; el = el.parentElement) {
          chain.push(el);
        }
        if (!chain.length || !chain[chain.length - 1].querySelector(REEL_ITEM_MARK)) return;
        for (var i = 0; i < chain.length; i++) {
          if (scrolls(chain[i])) {
            chain.length = i + 1;
            break;
          }
        }
        var top = chain[chain.length - 1];
        if (!top.querySelector(REEL_ITEM_MARK)) return;
        watchSize(video);
        var videoWidth = video.getBoundingClientRect().width;
        var spans = videoWidth > 0 && videoWidth >= top.getBoundingClientRect().width * 0.9;
        for (var j = 0; j < chain.length; j++) {
          var box = chain[j];
          if (box.hasAttribute(ATTR_WIDENED)) {
            widen.add(box);
            continue;
          }
          var width = box.getBoundingClientRect().width;
          if (spans && width > 0 && width < videoWidth - 1) {
            // Marked boxes keep their width through content.css; watching them would only report
            // the change this scan makes.
            widen.add(box);
            unwatchSize(box);
          } else {
            watchSize(box);
          }
        }
      });
    }

    function pauseVideosIn(el) {
      each('video', function (video) {
        if (!video.paused) {
          video.setAttribute(ATTR_PAUSED, '');
          try {
            video.pause();
          } catch (e) {
            // ignore
          }
        }
        video.muted = true;
      }, el);
    }

    function scan() {
      // A Reels address reached in a way the history hook could not see (for example the
      // Navigation API on a reload of the session history): leave it.
      checkCurrentLocation();

      var root = doc.documentElement;
      if (root) {
        var route = onExploreGrid() ? 'explore' : '';
        if ((root.getAttribute(ATTR_ROUTE) || '') !== route) {
          if (route) root.setAttribute(ATTR_ROUTE, route);
          else root.removeAttribute(ATTR_ROUTE);
        }
      }

      var keep = new Set();

      // 1. The Reels menu entry (side menu, bottom bar) and a profile's Reels tab.
      each('a[href]', function (anchor) {
        var href = anchor.getAttribute('href');
        if (!href || href.indexOf('/reels') === -1) return;
        var result = classifyReelUrl(href, loc.href);
        if (!result) return;
        var url = parseUrl(href, loc.href);
        if (result.kind === 'feed' && REELS_ROOT_PATH.test(url.pathname) && !anchor.closest('article')) {
          keep.add(slotOf(anchor));
        } else if (result.kind === 'profile-tab' && isTabLink(anchor)) {
          keep.add(slotOf(anchor));
        }
        // Other Reels links (a reel's sound, a creator's reels, links in posts, messages, captions)
        // stay visible; clicks on them are turned into the single reel or the home feed by the click
        // handler.
      });

      // 2. The Explore suggestions grid.
      if (onExploreGrid()) {
        var blocks = exploreGridBlocks();
        for (var i = 0; i < blocks.length; i++) keep.add(blocks[i]);
      }

      // 3. Messages: the reels a chat's reel player would scroll on to.
      var players = directPlayers();
      for (var k = 0; k < players.length; k++) {
        for (var m = 0; m < players[k].extras.length; m++) keep.add(players[k].extras[m]);
      }

      // Apply: unhide anything Instagram reused for something else, then hide the current set.
      each('[' + ATTR_HIDDEN + ']', function (el) {
        if (!keep.has(el)) unhide(el);
      });
      keep.forEach(function (el) {
        hide(el);
        pauseVideosIn(el);
      });

      // 4. Messages: the frame of a chat's reel player (after hiding, so hidden reels are skipped).
      var widen = new Set();
      forgetDetached();
      reelFrames(widen);
      each('[' + ATTR_WIDENED + ']', function (el) {
        if (!widen.has(el)) el.removeAttribute(ATTR_WIDENED);
      });
      widen.forEach(function (el) {
        if (!el.hasAttribute(ATTR_WIDENED)) el.setAttribute(ATTR_WIDENED, '');
      });
    }

    // ----- Styles (app bundle only) --------------------------------------------------------------

    var styleEl = null;

    function needsStyle() {
      return !!injectedCss && !(styleEl && styleEl.isConnected);
    }

    function ensureStyle() {
      if (!needsStyle()) return;
      // At document start the root element may not exist yet; the MutationObserver retries.
      var parent = doc.head || doc.documentElement;
      if (!parent) return;
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.setAttribute('data-antireel', '');
        styleEl.textContent = injectedCss;
      }
      parent.appendChild(styleEl);
    }

    function tryEnsureStyle() {
      try {
        ensureStyle();
      } catch (e) {
        // Hiding still works through the inline styles set by scan().
      }
    }

    // ----- Throttled scanning ---------------------------------------------------------------------

    var scanTimer = 0;
    var lastScanAt = 0;
    var warned = false;

    function scheduleScan() {
      if (scanTimer) return;
      var wait = Math.max(0, lastScanAt + SCAN_THROTTLE_MS - Date.now());
      scanTimer = win.setTimeout(runScan, wait);
    }

    // A scan right now, for changes that must not reach the screen first.
    function runScanNow() {
      if (scanTimer) {
        win.clearTimeout(scanTimer);
        scanTimer = 0;
      }
      runScan();
    }

    function addsReelPart(node) {
      var selector = 'video, ' + REEL_ITEM_MARK;
      return (typeof node.matches === 'function' && node.matches(selector)) ||
        (typeof node.querySelector === 'function' && !!node.querySelector(selector));
    }

    function runScan() {
      scanTimer = 0;
      lastScanAt = Date.now();
      try {
        ensureStyle();
        scan();
      } catch (e) {
        if (!warned && win.console) {
          warned = true;
          win.console.warn('[AntiReel] scan failed', e);
        }
      }
    }

    var observer = new MutationObserver(function (records) {
      // Runs before the next paint, so the stylesheet lands as soon as <html>/<head> exist.
      if (needsStyle()) tryEnsureStyle();
      // On Messages pages, a video or a reel's sound link being added may be a chat's reel player:
      // scan now, before it is painted, so its frame is never drawn cut off. Elsewhere, and for
      // everything else, the throttled scan is enough.
      var direct = onDirect();
      var changed = false;
      for (var i = 0; i < records.length; i++) {
        var record = records[i];
        if (record.type === 'attributes') {
          changed = true;
        } else {
          var added = record.addedNodes;
          for (var j = 0; j < added.length; j++) {
            if (added[j].nodeType !== 1) continue;
            changed = true;
            if (direct && addsReelPart(added[j])) {
              runScanNow();
              return;
            }
            if (!direct) break;
          }
        }
        if (changed && !direct) break;
      }
      if (changed) scheduleScan();
    });

    // ----- Wiring -----------------------------------------------------------------------------------
    // Listeners are registered first so that nothing below can prevent them from being installed.

    // pushState into a Reels route (Instagram opening the Reels feed): cancel it and load the single
    // reel or the home feed instead.
    win.addEventListener('antireel:beforepushstate', function (event) {
      if (typeof event.detail === 'string' && redirectIfReels(event.detail, 'pending')) event.preventDefault();
    }, true);

    // replaceState into a Reels route. Instagram does this ~200 ms after leaving the Reels feed (the
    // unmounting player writes its first reel's address over the page you went to, e.g. Messages).
    // Redirecting then would throw you out of that page, so the call is only skipped. Only when the
    // page itself is still on a Reels route is it a real Reels page, which is then replaced.
    win.addEventListener('antireel:beforereplacestate', function (event) {
      if (typeof event.detail !== 'string' || !classifyReelUrl(event.detail, loc.href)) return;
      event.preventDefault();
      if (classifyReelUrl(loc.href)) redirectIfReels(event.detail, 'current');
    }, true);

    win.addEventListener('antireel:locationchange', onRouteChange, true);
    win.addEventListener('popstate', onRouteChange, true);
    win.addEventListener('pageshow', onRouteChange, true);

    // Navigation API (Chromium): catches navigations into a Reels route that do not go through
    // history.pushState, before they happen.
    var navigation = win.navigation;
    if (navigation && typeof navigation.addEventListener === 'function') {
      navigation.addEventListener('navigate', function (event) {
        try {
          var url = event.destination && event.destination.url;
          if (!url || !event.cancelable || event.navigationType === 'traverse') return;
          if (!classifyReelUrl(url, loc.href)) return;
          if (event.navigationType === 'replace' && !classifyReelUrl(loc.href)) {
            event.preventDefault(); // stale Reels address, see above
            return;
          }
          event.preventDefault();
          redirectIfReels(url, 'pending');
        } catch (e) {
          // The history hook and the scan still catch it.
        }
      });
    }

    // Plain clicks and taps on Reels links (a reel in the feed, Explore, a message, the Reels menu
    // entry): open the single reel or the home feed instead of the Reels feed.
    win.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var anchor = findAnchor(event);
      if (!anchor) return;
      var result = classifyReelUrl(anchor.getAttribute('href'), loc.href);
      if (!result) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // "Original audio" on a post in the home feed leads to the home feed: stay put rather than
      // reloading the feed and losing your place in it.
      if (result.target === String(loc.href).split(/[?#]/)[0]) return;
      go(result.target, false);
    }, true);

    observer.observe(doc, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href', 'role']
    });
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', onRouteChange, { once: true });

    tryEnsureStyle();
    checkCurrentLocation();
    scheduleScan();
  }
})();
