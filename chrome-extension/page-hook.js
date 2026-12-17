/*
 * AntiReel page hook.
 *
 * Runs in the page's own JavaScript world (Chrome: content script with "world": "MAIN";
 * iPhone/Android app: bundled ahead of content.js). Content scripts in Chrome's isolated world cannot
 * see the page calling history.pushState/replaceState, which is how Instagram's single-page app
 * navigates, so this file wraps those two functions and reports each call as DOM events:
 *
 *   "antireel:beforepushstate"     cancelable, detail = absolute target URL (string), fired before
 *   "antireel:beforereplacestate"  the call. If a listener cancels it, the call is skipped (the
 *                                  blocker is already loading the single reel or the home feed, or
 *                                  the call was Instagram's stale Reels address; see content.js).
 *   "antireel:locationchange"      fired after the call.
 *
 * It contains no blocking logic, makes no network requests, and only runs on Instagram hosts.
 */
(function () {
  'use strict';

  var host = String(location.hostname).toLowerCase();
  if (host !== 'instagram.com' && host !== 'www.instagram.com' && host !== 'm.instagram.com') return;
  if (window.__antireelHistoryHook) return;
  Object.defineProperty(window, '__antireelHistoryHook', { value: true });

  var history = window.history;

  function absolute(url) {
    try {
      return new URL(String(url), location.href).href;
    } catch (e) {
      return null;
    }
  }

  function wrap(name, eventName) {
    var original = history[name];
    if (typeof original !== 'function') return;
    history[name] = function (state, unused, url) {
      if (url !== undefined && url !== null) {
        var target = absolute(url);
        var allowed = !target || window.dispatchEvent(
          new CustomEvent(eventName, { detail: target, cancelable: true })
        );
        if (!allowed) return undefined;
      }
      var result = original.apply(this, arguments);
      window.dispatchEvent(new Event('antireel:locationchange'));
      return result;
    };
  }

  wrap('pushState', 'antireel:beforepushstate');
  wrap('replaceState', 'antireel:beforereplacestate');
})();
