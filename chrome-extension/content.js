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
 * In the app (the bundle sets ANTIREEL_APP), a reel opens full screen instead, like a reel sent in a
 * chat: /reels/<id>/ is Instagram's phone player, locked to that one reel (the reels after it hidden
 * and paused, nothing to scroll on to), and /reel/<id>/, /<user>/reel/<id>/ and a tap on a reel's video
 * in a post lead there. Once you turn a video's sound on, the videos after it play with sound too.
 * The home feed is calmer: it opens on Following (For you is one tap away, the arrow at its top),
 * suggested posts from accounts you don't follow are hidden, and its videos don't start on their
 * own: each shows a still frame, and a tap opens the reel full screen.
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
  var USER_REEL_PATH = /^\/([A-Za-z0-9._]+)\/reel\/([A-Za-z0-9_-]+)\/?$/;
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
   *
   * With options.app (the phone app), a reel opens in Instagram's full-screen player instead, which
   * the app's blocker locks to that one reel:
   *   /reels/<id>/                       -> { kind: 'single', target: https://<host>/reels/<id>/ } (stays)
   *   /reel/<id>/, /<user>/reel/<id>/    -> { kind: 'viewer', target: https://<host>/reels/<id>/ }
   */
  function classifyReelUrl(input, base, options) {
    var app = !!(options && options.app);
    var url = parseUrl(input, base);
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
    if (!isReelHost(url.hostname)) return null;
    var origin = 'https://' + url.hostname.toLowerCase();
    var path = url.pathname;
    if (REELS_ROOT_PATH.test(path) || REELS_DEEP_PATH.test(path)) {
      return { kind: 'feed', target: origin + '/' };
    }
    var match = REELS_VIEWER_PATH.exec(path);
    if (match && app) {
      return { kind: 'single', reelId: match[1], target: origin + '/reels/' + match[1] + '/' };
    }
    match = match || BARE_REEL_PATH.exec(path);
    if (!match && app) {
      var byAuthor = USER_REEL_PATH.exec(path);
      if (byAuthor && RESERVED_SEGMENTS.indexOf(byAuthor[1]) === -1) match = [byAuthor[0], byAuthor[2]];
    }
    if (match) {
      return { kind: 'viewer', reelId: match[1], target: origin + (app ? '/reels/' : '/p/') + match[1] + '/' };
    }
    match = PROFILE_REELS_PATH.exec(path);
    if (match && RESERVED_SEGMENTS.indexOf(match[1]) === -1) {
      return { kind: 'profile-tab', target: origin + '/' + match[1] + '/' };
    }
    return null;
  }

  /**
   * Returns the URL a Reels route should be sent to, or null if the URL is not a Reels route (or, in
   * the app, is the full-screen player of one reel, which may load).
   */
  function getReelRedirect(input, base, options) {
    var result = classifyReelUrl(input, base, options);
    return result && result.kind !== 'single' ? result.target : null;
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
    var ATTR_HELD = 'data-antireel-held';
    var ATTR_FOLDED = 'data-antireel-folded';
    var SCAN_THROTTLE_MS = 250;
    var REDIRECT_GUARD_MS = 3000;
    // Set only by the app bundle; the Chrome extension ships content.css through the manifest.
    /* global ANTIREEL_INJECT_CSS, ANTIREEL_APP */
    var injectedCss = typeof ANTIREEL_INJECT_CSS === 'string' ? ANTIREEL_INJECT_CSS : '';
    // The phone app: reels open full screen (locked to one reel) and the sound stays on.
    var app = typeof ANTIREEL_APP === 'boolean' && ANTIREEL_APP;
    var urlOptions = { app: app };

    function classify(href) {
      return classifyReelUrl(href, loc.href, urlOptions);
    }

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
    // Where go() is sending the page: the Navigation API reports that load too, and in the app it can
    // be the full-screen player, a Reels address the handler below would otherwise cancel.
    var leavingTo = '';

    function go(target, replace) {
      var now = Date.now();
      if (now < redirectGuardUntil) return;
      redirectGuardUntil = now + REDIRECT_GUARD_MS;
      leavingTo = target;
      try {
        if (replace) loc.replace(target);
        else loc.assign(target);
      } catch (e) {
        redirectGuardUntil = 0;
        leavingTo = '';
      }
    }

    /** True when href is the full-screen player of the reel this page already shows (app). */
    function isThisReel(result) {
      if (!result || result.kind !== 'single') return false;
      var here = classify(loc.href);
      return !!here && here.kind === 'single' && here.reelId === result.reelId;
    }

    /**
     * mode 'current': the Reels URL is already the document/history entry -> replace it.
     * mode 'pending': a navigation to it has not committed yet -> navigate with a new entry.
     * In the app, the full-screen player of one reel stays where it is, and a navigation into it from
     * another page becomes a fresh load of it (so it starts at that reel).
     */
    function redirectIfReels(href, mode) {
      var result = classify(href);
      if (!result) return false;
      if (result.kind === 'single') {
        if (mode === 'current' || isThisReel(result)) return false;
        go(result.target, false);
        return true;
      }
      go(result.target, mode === 'current');
      return true;
    }

    function checkCurrentLocation() {
      redirectIfReels(loc.href, 'current');
    }

    function onRouteChange() {
      checkCurrentLocation();
      if (app) openFollowingInstead();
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

    // A post folded to a hairline instead of removed: Instagram's home feed counts a post with no
    // height as not yet measured and keeps 800 px of empty room for it (recorded 2026-12-19), so the
    // feed would go blank where hidden posts were.
    var FOLD_STYLE = [['height', '1px'], ['min-height', '0px'], ['overflow', 'hidden'], ['visibility', 'hidden']];

    function fold(el) {
      if (!el.hasAttribute(ATTR_FOLDED)) el.setAttribute(ATTR_FOLDED, '');
      for (var i = 0; i < FOLD_STYLE.length; i++) {
        if (el.style.getPropertyValue(FOLD_STYLE[i][0]) !== FOLD_STYLE[i][1]) {
          el.style.setProperty(FOLD_STYLE[i][0], FOLD_STYLE[i][1], 'important');
        }
      }
    }

    function unfold(el) {
      el.removeAttribute(ATTR_FOLDED);
      for (var i = 0; i < FOLD_STYLE.length; i++) {
        if (el.style.getPropertyPriority(FOLD_STYLE[i][0]) === 'important') el.style.removeProperty(FOLD_STYLE[i][0]);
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

    /** True on the full-screen player of one reel, /reels/<id>/ (app only; elsewhere it redirects). */
    function onSingleReel() {
      return app && REELS_VIEWER_PATH.test(loc.pathname);
    }

    /** Pages with a full-screen reel player that must stay on its first reel. */
    function onLockedPlayerPage() {
      return onDirect() || onSingleReel();
    }

    /** True on the home feed in the app: For you, Following and Favorites are all "/" plus a query. */
    function onHomeFeed() {
      return app && loc.pathname === '/';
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
     *
     * In the app, /reels/<id>/ is the same kind of player (Instagram's Reels feed starting at that
     * reel, its address unchanged while you scroll) and is locked the same way. Its list counts from
     * the first reel on, so the controls around it can be hidden before the next reels arrive.
     */
    function reelPlayers() {
      var players = [];
      if (!onLockedPlayerPage()) return players;
      var minimum = onSingleReel() ? 1 : 2;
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
        if (items.length < minimum) continue;
        if (items[0].querySelectorAll('video').length !== 1 || !items[0].querySelector(REEL_ITEM_MARK)) continue;
        players.push({ list: lists[i], shared: items[0], extras: items.slice(1) });
      }
      return players;
    }

    /**
     * The full-screen player's own menus outside the reel (app, /reels/<id>/): the "For you" menu at
     * the top switches the player to another feed of reels, so its button is hidden. The reel's own
     * buttons (its "More" menu among them) and the comments sheet, which opens outside the page's
     * main area, are not touched.
     */
    function playerMenus(players) {
      var found = [];
      var main = doc.querySelector(MAIN);
      if (!main || !players.length) return found;
      each('[aria-haspopup]', function (button) {
        for (var i = 0; i < players.length; i++) {
          if (players[i].list.contains(button)) return;
        }
        found.push(button);
      }, main);
      return found;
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

      // 3. Messages, and the app's full-screen player: the reels it would scroll on to.
      var players = reelPlayers();
      for (var k = 0; k < players.length; k++) {
        for (var m = 0; m < players[k].extras.length; m++) keep.add(players[k].extras[m]);
      }
      if (onSingleReel()) {
        var menus = playerMenus(players);
        for (var n = 0; n < menus.length; n++) keep.add(menus[n]);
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

      // 5. The app's full-screen player: its reel stays in place (content.css), should a swipe ever
      // get past the guard in wireAppExtras().
      var held = new Set();
      if (onSingleReel()) {
        for (var h = 0; h < players.length; h++) held.add(players[h].shared);
      }
      each('[' + ATTR_HELD + ']', function (el) {
        if (!held.has(el)) el.removeAttribute(ATTR_HELD);
      });
      held.forEach(function (el) {
        if (!el.hasAttribute(ATTR_HELD)) el.setAttribute(ATTR_HELD, '');
      });

      // 6. The app's home feed: posts suggested from accounts you don't follow, folded (see fold()).
      var folded = new Set();
      if (onHomeFeed()) {
        each('article', function (post) {
          if (isSuggestedPost(post)) folded.add(post);
        });
      }
      each('[' + ATTR_FOLDED + ']', function (el) {
        if (!folded.has(el)) unfold(el);
      });
      folded.forEach(function (el) {
        fold(el);
        pauseVideosIn(el);
      });
    }

    // ----- App: a tapped reel opens full screen ---------------------------------------------------

    // A second tap this soon after the first is Instagram's double tap (it likes the post).
    var DOUBLE_TAP_MS = 350;
    var pendingOpen = 0;

    /** The ID of the reel a post shows (its own link, or the post page's address), or null. */
    function reelIdOfPost(post) {
      var byLink = null;
      var asPost = null;
      each('a[href]', function (anchor) {
        var url = parseUrl(anchor.getAttribute('href'), loc.href);
        if (!url || !isReelHost(url.hostname)) return;
        var reel = BARE_REEL_PATH.exec(url.pathname) || USER_REEL_PATH.exec(url.pathname);
        if (reel && !byLink) byLink = reel[reel.length - 1];
        var postPath = /^\/(?:[A-Za-z0-9._]+\/)?p\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
        if (postPath && !asPost) asPost = postPath[1];
      }, post);
      if (byLink || asPost) return byLink || asPost;
      // A post page (/p/<id>/, /<user>/p/<id>/) shows one post: its ID is in the address.
      var here = /^\/(?:[A-Za-z0-9._]+\/)?p\/([A-Za-z0-9_-]+)\/?$/.exec(loc.pathname);
      return here && doc.querySelectorAll('article').length === 1 ? here[1] : null;
    }

    /**
     * A tap on a reel's video in a post (the home feed, a post page) opens that reel full screen,
     * as Instagram's own app does, after the double-tap window (a double tap stays Instagram's like).
     * Taps on the post's buttons and links (sound, tags, like, the author) are left alone. Returns
     * true when the tap was taken.
     */
    function openTappedReel(event) {
      var target = event.target;
      if (!target || typeof target.closest !== 'function') return false;
      if (target.closest('a[href], button, [role="button"], input, textarea, [role="dialog"]')) return false;
      var post = target.closest('article');
      if (!post || !post.querySelector(REEL_ITEM_MARK)) return false;
      var videos = post.querySelectorAll('video');
      if (videos.length !== 1) return false;
      var box = videos[0].getBoundingClientRect();
      if (!(event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom)) {
        return false;
      }
      var id = reelIdOfPost(post);
      if (!id) return false;
      if (pendingOpen) {
        win.clearTimeout(pendingOpen);
        pendingOpen = 0;
        return true;
      }
      pendingOpen = win.setTimeout(function () {
        pendingOpen = 0;
        go('https://' + loc.hostname.toLowerCase() + '/reels/' + id + '/', false);
      }, DOUBLE_TAP_MS);
      return true;
    }

    // ----- App: a calmer home feed ----------------------------------------------------------------
    // Recorded on the phone site 2026-12-19: the feed switcher at the top ("For you") offers
    // Following (/?variant=following) and Favorites; Following lists only accounts you follow, newest
    // first, with an arrow back to For you (/?variant=home). Instagram's Home tab is a link to "/",
    // which is For you. Its page is drawn from the address the server was asked for, so rewriting
    // the address while the page loads still shows For you: the app loads Following itself.

    var FOLLOWING_PATH = '/?variant=following';
    var FOLLOWING_KEY = 'antireel:following';
    // Should Instagram ever send Following back to "/", the app gives up instead of reloading again.
    var FOLLOWING_RETRY_MS = 10000;
    var SUGGESTED_LABEL = 'Suggested for you';

    function followingUrl() {
      return 'https://' + loc.hostname.toLowerCase() + FOLLOWING_PATH;
    }

    /** The plain home feed, "/" without a query: Instagram's Home tab, which shows For you. */
    function isPlainHome(href) {
      var url = parseUrl(href, loc.href);
      return !!url && isReelHost(url.hostname) && url.pathname === '/' && !url.search && !url.hash;
    }

    /** A load of the plain home feed (the app's start, a redirect from the Reels tab) opens Following. */
    function openFollowingInstead() {
      if (!onHomeFeed() || !isPlainHome(loc.href)) return;
      var now = Date.now();
      try {
        var last = Number(win.sessionStorage.getItem(FOLLOWING_KEY)) || 0;
        if (now - last >= 0 && now - last < FOLLOWING_RETRY_MS) return;
        win.sessionStorage.setItem(FOLLOWING_KEY, String(now));
      } catch (e) {
        return; // no storage, so no way to notice a loop: stay on For you
      }
      go(followingUrl(), true);
    }

    /**
     * A tap on Instagram's Home tab opens Following, in the page (no reload): the address is set and
     * Instagram's router is told, as on the browser's Back button. On Following itself it scrolls
     * back to the top, as Instagram's own Home tab does there.
     */
    function openFollowingFromTab() {
      if (String(loc.href) === followingUrl()) {
        if (typeof win.scrollTo === 'function') win.scrollTo(0, 0);
        return;
      }
      if (typeof win.PopStateEvent !== 'function') {
        go(followingUrl(), false);
        return;
      }
      try {
        win.history.pushState({}, '', FOLLOWING_PATH);
        win.dispatchEvent(new win.PopStateEvent('popstate', { state: win.history.state }));
      } catch (e) {
        go(followingUrl(), false);
      }
    }

    /** True for an element whose own text, spaces aside, is exactly label. */
    function saysExactly(el, label) {
      return (el.textContent || '').replace(/\s+/g, ' ').trim() === label;
    }

    /**
     * A post For you suggests from an account you don't follow: it carries Instagram's "Suggested for
     * you" line or a Follow button by the author's name (followed accounts' posts have neither).
     * Instagram's labels are matched in English, the language of the phone it was recorded on.
     */
    function isSuggestedPost(post) {
      var found = false;
      if ((post.textContent || '').indexOf(SUGGESTED_LABEL) !== -1) {
        each('span, div', function (el) {
          if (!found && !el.firstElementChild && saysExactly(el, SUGGESTED_LABEL)) found = true;
        }, post);
        if (found) return true;
      }
      each('button, [role="button"]', function (button) {
        if (!found && saysExactly(button, 'Follow')) found = true;
      }, post);
      return found;
    }

    // ----- App: the sound stays on ----------------------------------------------------------------
    // Instagram's phone site starts every video muted, even right after you turned the sound on for
    // the one before. In the app, once you turn a video's sound on, every video that starts after it
    // plays with sound too, until you mute one again. The choice lasts while the app is open
    // (sessionStorage), so it carries over into the full-screen player and back.

    var SOUND_KEY = 'antireel:sound';
    // A sound change of a video on screen this soon after one of your taps is your choice (the sound
    // button, a tap on the full-screen player, a story's mute button); others are Instagram's.
    var USER_TAP_MS = 1000;
    var soundOn = false;
    var lastTap = { at: 0 };
    var unmuting = { video: null, at: 0, until: 0 };
    var retries = typeof win.WeakMap === 'function' ? new win.WeakMap() : null;

    function readSoundSetting() {
      try {
        return win.sessionStorage.getItem(SOUND_KEY) === 'on';
      } catch (e) {
        return false;
      }
    }

    function setSound(on) {
      soundOn = on;
      try {
        if (on) win.sessionStorage.setItem(SOUND_KEY, 'on');
        else win.sessionStorage.removeItem(SOUND_KEY);
      } catch (e) {
        // Then it lasts for this page only.
      }
    }

    /** The highest box holding this one video: a post, or a player's item. */
    function videoItem(video) {
      var item = video;
      while (item.parentElement && item.parentElement !== doc.body && item.parentElement !== doc.documentElement &&
        item.parentElement.querySelectorAll('video').length === 1) {
        item = item.parentElement;
      }
      return item;
    }

    function onScreen(video) {
      var r = video.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < win.innerHeight;
    }

    /**
     * A video's own sound button: the feed's "Toggle audio" in the post, or the chat player's small
     * speaker button laid over the video (outside the video's own box). Null if there is none.
     */
    function soundButton(video) {
      var button = videoItem(video).querySelector('[aria-label="Toggle audio"]');
      if (button) return button;
      var box = video.getBoundingClientRect();
      var found = null;
      each('svg[aria-label="Audio is muted"], svg[aria-label="Audio is playing"]', function (icon) {
        if (found || icon.closest('[' + ATTR_HIDDEN + ']')) return;
        var candidate = icon.closest('button, [role="button"]');
        if (!candidate || candidate.querySelector('video')) return;
        var r = candidate.getBoundingClientRect();
        if (r.width > 120 || r.height > 120) return;
        if (r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom) found = candidate;
      });
      return found;
    }

    /**
     * Turns a playing video's sound on: with its own sound button where there is one (so Instagram's
     * speaker icon stays right), otherwise directly (the full-screen player has no button; a tap on
     * its video toggles the sound, and a script tap could make a double tap = like).
     */
    function unmute(video) {
      if (!video.muted || video.closest('[' + ATTR_HIDDEN + ']')) return;
      var button = soundButton(video);
      var icon = button && button.querySelector('svg[aria-label]');
      // Instagram already thinks the sound is on: a press would turn it off in its state.
      if (icon && icon.getAttribute('aria-label') === 'Audio is playing') button = null;
      markUnmuting(video);
      if (button) {
        button.click();
        win.setTimeout(function () {
          if (soundOn && video.muted && !video.paused) {
            markUnmuting(video);
            video.muted = false;
          }
        }, 250);
        return;
      }
      video.muted = false;
    }

    function markUnmuting(video) {
      var now = Date.now();
      unmuting = { video: video, at: now, until: now + 600 };
    }

    function wireAppExtras() {
      soundOn = readSoundSetting();

      // Your taps: a pointerup (a scroll ends in pointercancel instead) or a click. Script clicks,
      // such as unmute()'s on a sound button, are not trusted and don't count.
      function rememberTap(event) {
        if (event.isTrusted) lastTap = { at: Date.now(), target: event.target };
      }
      win.addEventListener('pointerup', rememberTap, true);
      win.addEventListener('click', rememberTap, true);

      doc.addEventListener('volumechange', function (event) {
        var video = event.target;
        if (!video || video.tagName !== 'VIDEO' || video.closest('[' + ATTR_HIDDEN + ']')) return;
        var now = Date.now();
        var mine = video === unmuting.video && now < unmuting.until;
        var tapped = now - lastTap.at < USER_TAP_MS;
        if (tapped && (!mine || lastTap.at > unmuting.at) && onScreen(video)) {
          setSound(!video.muted);
          return;
        }
        if (mine || tapped) return;
        // Instagram muting a playing video on its own while the sound is meant to be on: once more,
        // at most three times per video, so the two never fight.
        if (soundOn && video.muted && !video.paused && onScreen(video)) {
          var count = retries ? retries.get(video) || 0 : 3;
          if (count < 3) {
            retries.set(video, count + 1);
            unmute(video);
          }
        }
      }, true);

      // The home feed's videos don't start on their own: Instagram starts each one as it scrolls into
      // view, and it is paused at once, so it shows a still frame under Instagram's play icon
      // (Instagram leaves it paused; recorded 2026-12-19). A tap on a reel opens it full screen
      // (openTappedReel); a tap on any other video in a post plays it there.
      doc.addEventListener('play', function (event) {
        var video = event.target;
        if (!onHomeFeed() || !video || video.tagName !== 'VIDEO') return;
        var post = video.closest('article');
        if (!post) return;
        var tapped = Date.now() - lastTap.at < USER_TAP_MS && lastTap.target && lastTap.target.nodeType === 1 &&
          post.contains(lastTap.target);
        if (tapped) return;
        try {
          video.pause();
        } catch (e) {
          // ignore
        }
      }, true);

      doc.addEventListener('playing', function (event) {
        var video = event.target;
        if (soundOn && video && video.tagName === 'VIDEO' && video.muted) unmute(video);
      }, true);

      // The app's volume buttons (iPhone/Android): the app dispatches this event in the page.
      win.addEventListener('antireel:soundon', function () {
        setSound(true);
        each('video', function (video) {
          if (!video.paused && onScreen(video)) unmute(video);
        });
      }, true);

      // The full-screen player moves on to the next reel with its own swipe: pointer moves that slide
      // the reel away with a transform, not a scroll (recorded 2026-12-19). On the locked player no
      // finger move reaches Instagram's page, so a swipe leaves the reel where it is; taps (sound,
      // like, comment, share) still do, and so does everything in a sheet such as the comments.
      win.addEventListener('pointermove', function (event) {
        if (!onSingleReel()) return;
        var target = event.target;
        if (target && typeof target.closest === 'function' &&
          target.closest('[role="dialog"], input, textarea, [contenteditable="true"]')) return;
        event.stopImmediatePropagation();
        if (event.cancelable) event.preventDefault();
      }, { capture: true, passive: false });

      // Safety net for the full-screen player: should Instagram's page change so that the reels
      // after the first are not found and hidden, scrolling the player snaps back to its first reel.
      // Only boxes holding a video count; the comments sheet scrolls as usual.
      doc.addEventListener('scroll', function (event) {
        if (!onSingleReel()) return;
        var box = event.target;
        if (!box || box.nodeType !== 1 || box.scrollTop === 0 || !box.querySelector('video')) return;
        if (box.closest('[role="dialog"]')) return;
        box.scrollTop = 0;
      }, true);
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
      // On Messages pages (and the app's full-screen player), a video or a reel's sound link being
      // added may be a reel player or its next reel: scan now, before it is painted, so its frame is
      // never drawn cut off and the next reel never shows. Elsewhere, and for everything else, the
      // throttled scan is enough.
      var direct = onLockedPlayerPage();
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
    // In the app's full-screen player, Instagram rewrites the reel's own address (same reel): that is
    // let through; a replaceState to another reel there is skipped, so the player stays on its reel.
    win.addEventListener('antireel:beforereplacestate', function (event) {
      if (typeof event.detail !== 'string') return;
      var result = classify(event.detail);
      if (!result || isThisReel(result)) return;
      event.preventDefault();
      var here = classify(loc.href);
      if (here && here.kind !== 'single') redirectIfReels(event.detail, 'current');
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
          if (url === leavingTo) return; // the load go() started
          var result = classify(url);
          if (!result || isThisReel(result)) return;
          var here = classify(loc.href);
          if (event.navigationType === 'replace' && (!here || here.kind === 'single')) {
            event.preventDefault(); // stale Reels address, or the locked player moving on; see above
            return;
          }
          event.preventDefault();
          redirectIfReels(url, 'pending');
        } catch (e) {
          // The history hook and the scan still catch it.
        }
      });
    }

    if (app) wireAppExtras();

    // Plain clicks and taps on Reels links (a reel in the feed, Explore, a message, the Reels menu
    // entry): open the single reel or the home feed instead of the Reels feed.
    win.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var anchor = findAnchor(event);
      if (!anchor) {
        if (app) openTappedReel(event);
        return;
      }
      // The app: Instagram's Home tab opens the Following feed rather than For you.
      if (app && isPlainHome(anchor.getAttribute('href'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        openFollowingFromTab();
        return;
      }
      var result = classify(anchor.getAttribute('href'));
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
    if (app) openFollowingInstead();
    scheduleScan();
  }
})();
