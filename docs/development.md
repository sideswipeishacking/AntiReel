# Development

How AntiReel is put together, what Instagram's pages do, how to test it, and how to fix it when Instagram changes its pages.

**Contents:** [Project layout](#project-layout) · [How Instagram's pages behave](#how-instagrams-pages-behave) · [How the blocker works](#how-the-blocker-works) · [App internals](#app-internals-iphone-and-android) · [Changing the blocker](#changing-the-blocker) · [Tests](#tests) · [Manual test checklist](#manual-test-checklist) · [Icons](#icons)

---

## Project layout

```
chrome-extension/
  manifest.json      MV3 manifest: one permission (declarativeNetRequestWithHostAccess) + Instagram hosts
  rules.json         declarativeNetRequest redirects for full page loads of Reels addresses
  page-hook.js       runs in the page ("MAIN" world): reports history.pushState/replaceState
  content.js         the blocker: redirects + hiding (shared with the phone app; single source of truth)
  content.css        hides Reels entry points before they paint (shared with the phone app)
  icons/             16/32/48/128 px
mobile-app/                      the Expo project for iPhone and Android (run all npx eas / npx expo commands here)
  App.tsx, index.ts              entry points
  src/BrowserScreen.tsx          WebView, toolbar, loading/error states, link prompts
  src/navigationPolicy.ts        which URLs may load (pure functions, unit-tested)
  src/blocker/blockerScript.generated.ts   page-hook.js + content.js + content.css bundled for the WebView
  src/components/                toolbar, first-run notice, error panel, link dialog (Android)
  modules/antireel-volume/       native module (Swift + Kotlin): reports volume button presses
  src/firstRun.ts, src/theme.ts  first-run flag (AsyncStorage), colors
  app.json, eas.json             Expo and EAS configuration
  assets/                        app icon, Android adaptive icon layers, splash image
scripts/
  build-app-blocker.js   regenerates the app bundle from chrome-extension/
  chrome-smoke-test.js   live test against real Instagram (logged out, signed in, app bundle)
  generate-icons.py      regenerates all icons (needs Pillow)
docs/                    the guides, and the README images (docs/images/)
test.js                  unit and configuration tests (Node's built-in test runner)
CHANGELOG.md             what changed in each version
CONTRIBUTING.md          reporting problems, making changes
LICENSE                  MIT
```

---

## How Instagram's pages behave

Checked on www.instagram.com on 2026-12-16/17, signed in, at desktop width and at phone width (412 px), in Brave 1.99; the rows on the full-screen player and sound on 2026-12-19, as the iPhone web view at the app's size (393 × 700 points). The blocker is written against these findings; re-check them when something breaks.

| What | Finding | Consequence for AntiReel |
|---|---|---|
| **The Reels feed** | `/reels/` and `/reels/<id>/` are one endless, virtualized player (`main [data-virtualized] video`); scrolling changes the address to the next reel with `history.pushState`/`replaceState` | Every `/reels/…` address is a Reels-feed address |
| **`/reel/<id>/` on desktop** | Instagram's server answers it with a redirect to `/reels/<id>/`, i.e. into the Reels feed | `/reel/<id>/` is not a safe target; it is redirected like the feed |
| **`/reel/<id>/` at phone width** | A single post page (one `article`, no player list) | Harmless, but treated like desktop for one consistent rule |
| **`/p/<id>/`** (also `/<user>/p/<id>/`) | For a reel: the reel with its comments, desktop and phone width; scrolling shows "More posts from …" thumbnails, never the next reel; the address stays | **The target for every reel the extension opens** |
| **`/<user>/reel/<id>/`** | A single post page on desktop. Profile grids link reels here, and a reel's date in the phone feed | Extension: left alone. App: opens `/reels/<id>/`, the locked full-screen player |
| **A reel in the desktop feed** | The video sits inside `<a href="/reels/<id>/">`; a click calls `history.pushState('/reels/<id>/')` and mounts the Reels feed | Caught by the click handler (and, failing that, by the pushState hook) |
| **A reel in the phone-width feed** | Tapping the video pauses it and does not navigate; its date ("1 day ago") links to `/<user>/reel/<id>/`. The tap lands on a plain `div` over the video, inside the post's `article` | Extension: nothing to do. App: a tap on the video opens the reel full screen, 350 ms later unless a second tap (Instagram's double-tap like) follows |
| **"Original audio"** on a reel | Links to `/reels/audio/<id>/`, a grid of more reels. Every reel has such a link, also in the chat player below | The link stays visible; opening it goes to the home feed (a click in the feed does nothing) |
| **A reel shared in a chat, desktop** | The shared reel is a card (`div[role="button"]`, no link). Tapping it calls `history.pushState('/reels/<id>/')` and mounts the Reels feed | Caught by the pushState hook: `/p/<id>/` opens |
| **A reel shared in a chat, phone** (iPhone or Android web view, checked as the iPhone web view on 2026-12-17) | Tapping the card opens a full-screen player **in place**: the address stays `/direct/t/<chat>/` (only a `replaceState` to the same address). The list holds the shared reel first, then one block with the next reels from other creators; scrolling goes on through them. Each item has a video, a sound button, Like/Comment/Share/More buttons, the reel's `/reels/audio/<id>/` link and the author's `/<user>/reels/` link. The reel's ID appears nowhere in the page. The video sits in a frame that Instagram sizes to 9:16 of the available height, after the player appears, while the video and its buttons span the full width: when the area is wider than 9:16 (in the app, whose toolbar and Instagram's reply bar take height: 393 × 700 points on an iPhone), the frame cuts off the right side, a black stripe over the buttons. Instagram's own page does this too at that size | No address to redirect. `content.js` hides everything after the first item, which leaves the shared reel with its buttons and nothing to scroll to (Instagram keeps loading reels into the hidden block; they stay hidden and paused), and widens a frame narrower than the player |
| **`/reels/<id>/` at phone width** (2026-12-19) | Instagram's full-screen player: one fixed, scrolling list (655 px high in the app) of reels, the requested one first, then about five more that load over time. Each holds a video, Like/Comment/Repost/Share/More buttons and the reel's `/reels/audio/<id>/` link. No sound button (a tap on the video turns the sound on or off) and no seek bar. A "For you ▾" menu (`[aria-haspopup="menu"]` in `main`, outside the list) switches the player to other feeds. Comments open in a `[role="dialog"]` outside `main`, and the reel pauses while they are open. Moving on is Instagram's own swipe: **pointer moves** slide the reel away with `transform: translateY(-655px)`, with no scroll event and no change of address; blocking `touchmove` does not stop it, blocking `pointermove` does | In the app, the target for every reel: the reels after the first are hidden and paused, the menu button is hidden, and `pointermove` never reaches the page outside a dialog or text field |
| **Opening the player in-page** (2026-12-19) | Instagram's router won't draw it after a `pushState` and a synthetic `popstate`, nor from its own Reels link with a changed address; it then renders the post page | The app always loads `/reels/<id>/` afresh. Back reloads the feed at its top (Chromium keeps no back-forward cache for it) |
| **Sound at phone width** (2026-12-19) | Every video starts muted, even right after you turned the sound on for the one before. Feed posts: `[aria-label="Toggle audio"]` with an `svg` labelled "Audio is muted" / "Audio is playing"; a script `.click()` works and updates the icon. Chat player: a 32 × 32 `role="button"` with the same `svg` labels, laid over the video but outside the video's own box. Full-screen player: setting `video.muted = false` works, but Instagram's own state stays "muted", so its next tap does nothing | The app presses those buttons where there are any, so Instagram's icon matches; in the full-screen player it sets `muted` directly (a script tap on the video could add up to a double tap, a like) |
| **The home feed's switcher** (2026-12-19) | The phone site's header reads "For you ▾" (`[aria-haspopup="menu"]`); its menu offers Following (`/?variant=following`) and Favorites (`/?variant=favorites`). Following lists only accounts you follow, newest first, with an arrow back to For you (`a[href="/?variant=home"]`). Instagram's Home tab is a link to `/`, which is For you. The page is drawn from the address the server was asked for: rewriting `/` to `/?variant=following` while it loads still shows For you. A `pushState('/?variant=following')` plus a `popstate` makes Instagram's router show Following | App: a load of plain `/` is replaced by `/?variant=following`; a tap on the Home tab does the `pushState` + `popstate` (no reload) |
| **Suggested posts** (2026-12-19) | In For you, posts from accounts you don't follow carry "Suggested for you" and/or a Follow button (`div[role="button"]` with the text "Follow") by the author's name; posts from accounts you follow carry neither, and Following has none at all | App: such posts are folded away on the home feed (English labels only) |
| **The feed's list** (2026-12-19) | Virtualized: one flex column of `article`s with a `padding-bottom` of 800 px for every post it counts as unmeasured, and a post with no height counts as unmeasured. Hiding posts with `display: none` left screens of empty room | Posts are folded to a 1 px hairline (`data-antireel-folded`), which Instagram measures, instead of removed |
| **Feed autoplay** (2026-12-19) | Instagram calls `play()` on each feed video as it scrolls into view, once; a `pause()` right then stays, and Instagram shows its play icon over the still frame | App: home-feed videos are paused as they start, unless you tapped that post within a second |
| **Reels menu entry** | Desktop side menu and the phone-width bottom bar: `a[href="/reels/"]`, wrapped in `div`/`span`s, one item of six in the bottom bar. Logged out, the bottom-bar item also holds an empty badge element | Hidden together with its wrappers (no gap) |
| **Profile tabs** | `div[role="tablist"]` with `a[role="link"]` tabs: Posts `/<user>/`, Reels `/<user>/reels/`, Tagged `/<user>/tagged/` | The Reels tab is hidden; `/<user>/reels/` opens the profile |
| **Explore** (`/explore/`) | The search box (`input[aria-label="Search input"]`) is inside `main`. Desktop: one column holding search, the *For you / Not personalized* tabs and the grid. Phone width: `main > nav` (search) + `main > div` (grid). Tiles link to `/p/<id>/`; many are videos | The grid is hidden at the highest level that holds no search box; its videos are paused |
| **Stories** | `/stories/<user>/<id>/`, highlights `/stories/highlights/<id>/`; the tray is `[data-pagelet="story_tray"]`. "Watch full reel" in a story links to `/p/<id>/` | Untouched |
| **Stale Reels address** | Reported by the prior-art blocker [shbernal/instagram-feed-blocker](https://github.com/shbernal/instagram-feed-blocker) (MIT): about 200 ms after you leave the Reels feed, Instagram calls `replaceState('/reels/<id>/')` while the next page (e.g. Messages) renders | `replaceState` to a Reels address is skipped, not redirected, unless the page is still on a Reels address |
| **External links** | Go through `l.instagram.com/?u=<target>` | The app unwraps it and names the real site in its prompt |
| **Class names** | Generated, change with every Instagram release | Nothing in AntiReel uses a class name |
| **Automation** | Rapid page loads that switch between a desktop and a phone user agent on one signed-in session got the test account a reCAPTCHA check | The signed-in smoke test keeps one browser identity and spaces its loads |

Brave also strips Instagram's `igsh` share parameter from links with its own internal redirect, before the extension's rules see the request; the rules then act on the clean address.

---

## How the blocker works

| Situation | Handled by |
|---|---|
| Full page load of `/reels/`, `/reels/<id>/`, `/reel/<id>/`, `/reels/audio/…` or `/<user>/reels/` (typed address, external link, reload) | `rules.json` redirects before the page loads (Chrome DevTools shows it as *307 Internal Redirect*) |
| In-page (SPA) navigation into the Reels feed | `page-hook.js` sees `history.pushState` before it happens; `content.js` cancels it and loads `/p/<id>/` (or the home feed; in the app, `/reels/<id>/` afresh) |
| Instagram's stale `replaceState` to a Reels address | `content.js` skips the call and stays on the page; only if the page itself is on a Reels address does it replace it |
| Navigations that bypass `history` (Chromium's Navigation API) | `content.js` listens to `navigation`'s `navigate` event with the same rules (back/forward is left to `popstate`) |
| Plain click on a Reels link | `content.js` intercepts it and loads `/p/<id>/` (in the app, also for `/<user>/reel/<id>/`: `/reels/<id>/`). Ctrl/Cmd/middle clicks are left alone; the new tab is redirected by `rules.json` |
| App: a tap on a reel's video in a post (feed, post page) | `openTappedReel()`: the post's `/reel/` or `/p/` link (or the post page's address) gives the ID; `/reels/<id>/` loads after 350 ms, unless a second tap comes first. Taps on links and buttons are left alone |
| App: the full-screen player, `/reels/<id>/` | Allowed to load. Its reels after the first and its "For you" menu are hidden (`reelPlayers()`, `playerMenus()`, scanned at once, like a chat's player), `pointermove` outside dialogs and text fields is stopped in the capture phase, and as safety nets a box holding a video snaps back to the top when scrolled and the reel is pinned with `transform: none` (`data-antireel-held`). Instagram's `replaceState` to the same reel passes; one to another reel is skipped. The Navigation API handler lets through the load `go()` started |
| App: sound | Your tap on a sound control (a `volumechange` of an on-screen video within 1 s of a trusted `pointerup`/`click`) sets or clears `sessionStorage['antireel:sound']`. While it is set, every video that starts playing is unmuted (`playing`, capture phase). If Instagram mutes a playing video on its own, it is unmuted again, at most three times per video. An `antireel:soundon` event on `window` does the same as turning the sound on, for the app's volume buttons |
| The Reels menu entry, a profile's Reels tab, the Explore grid | `content.css` (instant) + `content.js` (throttled `MutationObserver`, at most one scan every 250 ms, no polling) |
| A reel opened from a chat on a phone (Instagram's player keeps the chat's address) | `content.js` hides every reel after the shared one and widens its frame, on Messages pages only. The frame is widened before it is ever painted: on Messages pages a scan runs at once (not throttled) when a video or a reel's sound link is added, and a `ResizeObserver` on the frame's boxes rescans at once when Instagram resizes them, which adds no elements |

**One classifier, three copies.** `classifyReelUrl()` in `content.js`, the regexes in `rules.json` and `getReelRedirect()` in the app's `navigationPolicy.ts` implement this table. The app opens reels in Instagram's full-screen player, which its blocker locks to one reel; on the desktop site that player is the Reels feed itself, so the extension opens the post page. `content.js` gives the app's column when the bundle sets `ANTIREEL_APP` (`classifyReelUrl(url, base, { app: true })`):

| Address (www, m or bare `instagram.com`, http or https; query and fragment dropped) | Extension (`rules.json`, `content.js`) | App (`content.js` in the bundle, `navigationPolicy.ts`) |
|---|---|---|
| `/reels/`, `/reels`, `/reels/audio/…`, `/reels/<x>/<more>` | `https://<host>/` | `https://<host>/` |
| `/reels/<id>/` | `https://<host>/p/<id>/` | unchanged (the locked player) |
| `/reel/<id>/` | `https://<host>/p/<id>/` | `https://<host>/reels/<id>/` |
| `/<user>/reel/<id>/` | unchanged | `https://<host>/reels/<id>/` |
| `/<user>/reels/` (not `accounts`, `direct`, `explore`, `p`, `stories`, `tv`) | `https://<host>/<user>/` | `https://<host>/<user>/` |
| everything else (`/p/…`, `/stories/…`, `/explore/…`, `/direct/…`, other hosts) | unchanged | unchanged |

`test.js` runs one list of 60 addresses through all three, each with both columns. The rules avoid what Chrome's RE2 rejects: lookaround, backreferences, and counted repetition such as `{1,30}`, which pushes a rule past Chrome's 2 KB compiled-regex cap so that Chrome silently drops it (found by the smoke test). Overlapping rules are ordered by priority; the one `allow` rule keeps `/explore/reels/` and the like from being read as a profile tab.

**Hiding** uses only link targets, roles, landmarks and attributes the blocker sets itself, never Instagram's class names:

- the Reels menu entry: `a[href="/reels/"]` (the Reels feed itself, not a sound's page or a creator's reels) outside posts, plus the wrappers around it that hold nothing else: no other link, button, image, icon, media, form field or post (up to six levels, stopping at `nav`, `main`, `role="tablist"` and `role="navigation"`). Empty elements are allowed, such as the badge next to the logged-out bottom-bar link;
- a profile's Reels tab: a `/<user>/reels/` link inside `role="tablist"`;
- the Explore grid, only on `/explore/` itself: for each post link in `main`, the highest ancestor that holds no `input` or `textarea`. Videos in it are paused and muted. `content.css` hides the phone-width grid (`main > :not(nav):not(:has(input))`) before it paints;
- the reels after a shared one, only on `/direct/…` pages: for each video, the highest ancestor holding only that video is an item and its parent a list. When the list's first item holds exactly one video and a `/reels/audio/` link (a reel, not a video message), every later child holding a video is hidden, its videos paused and muted. A chat's own video messages have no such link, so a chat is never cut short;
- the shared reel's frame, in the same player (`reelFrames()`): for each video, the boxes holding only that video, up to the player's scrolling list. When they hold a `/reels/audio/` link and the video spans them, every box narrower than the video is marked `data-antireel-widened`, and `content.css` gives it `min-width: 100%` (it never makes a box narrower than Instagram did). This does not wait for the next reels, which Instagram adds seconds later (the first version did, so the stripe showed for those seconds on the iPhone). Leaving Messages removes the mark;
- in the app, the reels after the first in the full-screen player `/reels/<id>/`, by the same rule (there the list counts from its first reel, before Instagram adds the next), and the player's menu buttons outside the reel list;
- in the app, on the home feed (`/` with any query), every `article` that holds an element whose own text is exactly "Suggested for you" or a button whose text is exactly "Follow". These are folded rather than hidden (`data-antireel-folded`: height 1 px, overflow and visibility hidden, inline and in `content.css`), because Instagram's virtualized feed keeps 800 px of room for a post with no height. Their videos are paused and muted.

Whatever Instagram reuses for something else is shown again on the next scan. Redirects have a 3-second guard window, so they can't loop.

The blocker is local and self-contained. It makes no network requests, and uses no `eval` and no `innerHTML`. `test.js` enforces this.

---

## App internals (iPhone and Android)

`mobile-app/` is one Expo project for both platforms. The code is shared; the few platform differences are marked with `IS_ANDROID` in `src/BrowserScreen.tsx`.

### Navigation policy (`mobile-app/src/navigationPolicy.ts`)

Every main-frame navigation in the WebView goes through this policy:

| Main-frame URL | Result |
|---|---|
| `instagram.com` and any `*.instagram.com` (www, m, help, accountscenter) | allowed |
| Reels addresses on instagram.com / www / m (the app's column above) | cancelled, replaced by the full-screen player `/reels/<id>/`, the home feed or the profile; `/reels/<id>/` itself loads |
| `http://` Instagram URL | upgraded to `https://` (App Transport Security / Android's cleartext block stay on) |
| `l.instagram.com/?u=<target>` (Instagram's link redirect) | an Instagram target loads directly (Reels addresses resolved); any other target is treated as that site |
| any other website, including facebook.com | blocked; prompt naming the site with *Stay here* / *Open in Safari* (iPhone) or *Open in browser* (Android) |
| other schemes (`instagram:`, `intent:`, `mailto:`, `data:` …) | blocked |
| sub-frames (Instagram's `facebook.com/instagram/login_sync/` frame, embeds) | web content allowed, app-launching schemes blocked; nothing is injected into sub-frames |

The WebView's `originWhitelist` is `['*']` on purpose. With anything narrower, react-native-webview hands non-matching URLs straight to `Linking.openURL`, which would open other apps on its own. With `['*']`, every URL goes through the policy above.

**Android differences** (found while testing AntiShort, AntiReel's sibling, in the emulator; the code is shared):

- react-native-webview on Android does not say which frame a navigation belongs to: `isTopFrame` is missing at runtime, although its TypeScript type is `boolean`. Android only asks about main-frame loads and about sub-frame loads with non-http(s) schemes, so the policy treats an unknown frame as the top frame. Content the page made itself (`about:`, `blob:`, `data:`) passes without a prompt. Without this, any website could load in the app, because a missing `isTopFrame` would read as "sub-frame".
- If the app's JavaScript takes longer than 250 ms to answer `onShouldStartLoadWithRequest`, react-native-webview lets the navigation through. As a safety net, `onLoadStart` re-checks every main-frame load on Android, stops a load the policy does not allow, and goes back.

### How the blocker gets into the page

The blocker (`page-hook.js` + `content.js` + `content.css`, bundled into `src/blocker/blockerScript.generated.ts`) is passed as `injectedJavaScriptBeforeContentLoaded` with `injectedJavaScriptBeforeContentLoadedForMainFrameOnly`.

- **iPhone:** react-native-webview 14 makes it a `WKUserScript` injected **at document start**, before Instagram's own scripts, in the main frame only.
- **Android:** the library evaluates it in the main frame when the page starts loading (`onPageStarted`). Android also passes the same script as `injectedJavaScript`, which runs again when the page has loaded; the script returns immediately if it is already running in that document.

Instagram's Content Security Policy accepts the `<style>` element the script adds (checked by the smoke test's app-bundle lane). If a future policy refused it, hiding would still work through the inline styles the scan sets.

Neither platform matches these scripts per site, so the script is attached to every main-frame document. **Its first statement checks the hostname and returns immediately unless the page is `instagram.com`, `www.instagram.com` or `m.instagram.com`.** With the navigation policy, the only other main-frame pages possible are other Instagram subdomains, and the script does nothing there. No JavaScript bridge (`onMessage`) is exposed to web pages.

### WebView and app settings

- **JavaScript** is enabled because Instagram needs it. The **user agent** is not changed.
- **TLS** checks are untouched. **iPhone:** App Transport Security is strict (`NSAppTransportSecurity: { NSAllowsArbitraryLoads: false }`, no exceptions). **Android:** cleartext traffic stays off (Android's default) and `mixedContentMode="never"`.
- **Permissions:**
  - Pages' live camera and microphone requests (`getUserMedia`) are denied.
  - Uploads go through the file picker:
    - **iPhone:** the picker offers *Take Photo or Video* and the photo library. iOS terminates an app that uses the camera without a usage text, so `app.json` declares `NSCameraUsageDescription`, `NSMicrophoneUsageDescription` and `NSPhotoLibraryUsageDescription` (each asked only when first used). There are no entitlements and no background modes.
    - **Android:** `android.permissions` is `[]`. Camera, microphone, location, storage, overlay and vibration are listed in `android.blockedPermissions`, which removes them from the merged manifest. The picker (an Android intent) needs none of them.
- **Android backups** are off (`allowBackup: false`), so cookies (your Instagram sign-in) aren't copied into device backups.
- **Android Back button:** goes back in the page history (`BackHandler`); at the start of the history it leaves the app.
- **Android menus:** `ActionSheetIOS` and `Alert.prompt` are iOS-only, so Android uses an alert with three buttons and its own link dialog (`src/components/LinkPrompt.tsx`).
- **Android errors:** after a failed load, Android shows its own error page and reports it as a new load. The app ignores that report so its error panel stays, and *Try again* loads the URL afresh. If the page's process dies (`onRenderProcessGone`), the WebView is replaced.
- **iPhone only:** link previews are off, so long-press previews can't load pages outside the policy; edge swipes go back and forward. Picture-in-picture is off (`allowsPictureInPictureMediaPlayback={false}`): a floating reel would defeat the point.
- **Inline playback** is on, **fullscreen video** is allowed on Android (`allowsFullscreenVideo`), and **web inspection** is enabled only in development builds.
- **Over-the-air updates:** see [Updates](#updates-over-the-air) below.

### The calmer home feed (app)

All in `content.js`, app only (`ANTIREEL_APP`); the extension leaves the feed as it is.

- **Following first.** The app's start page and toolbar Home are `HOME_URL = https://www.instagram.com/?variant=following` (`navigationPolicy.ts`). A load of plain `/` (a redirect from the Reels tab, Instagram after sign-in) is replaced by Following at document start (`openFollowingInstead()`). Should Instagram ever send Following back to `/`, the app gives up for 10 seconds (`antireel:following` in `sessionStorage`) rather than reloading in a loop. A tap on Instagram's Home tab (`a[href="/"]`) opens Following in the page (`openFollowingFromTab()`); on Following it scrolls to the top. For you (`/?variant=home`, the arrow at Following's top, or the switcher) is left alone.
- **No suggested posts:** folded, see the hiding rules above.
- **Tap to play.** A `play` listener pauses every video in an `article` on the home feed unless your last tap (a trusted `pointerup` or `click`, within a second) was inside that post. A tap on a reel's video opens it full screen (`openTappedReel()`); a tap on any other video in a post (a carousel's) plays it there.

### Volume buttons (`modules/antireel-volume/`)

A local Expo module, autolinked from `mobile-app/modules/` (`expo-module.config.json`: `AntiReelVolumeModule` on both platforms). `BrowserScreen.tsx` listens to its `onVolumeChange` event and, for any volume above 0, injects `window.dispatchEvent(new Event('antireel:soundon'))`, which `content.js` answers by turning the sound on for the playing video and the ones after it.

- **iPhone** (`ios/AntiReelVolumeModule.swift`): key-value observation of `AVAudioSession.outputVolume`. iOS reports it only while the app's audio session is active, so listening sets the category to `.ambient` with `.mixWithOthers` (other apps' music keeps playing; the session plays nothing) and activates it, again after an interruption ends and when the app returns to the foreground.
- **Android** (`android/.../AntiReelVolumeModule.kt`): a receiver for the system's `android.media.VOLUME_CHANGED_ACTION`, media stream only. While it listens, the activity's `volumeControlStream` is the media stream, so the buttons change media volume (not the ringer's) even before a video plays.
- **Optional:** `index.ts` loads it with `requireOptionalNativeModule`, so a build without the module (iOS and Android 1.0.0) runs the same JavaScript, with no volume buttons.
- Nothing is reported when the volume doesn't change: volume up at full volume, volume down at zero.

### Updates (over the air)

`expo-updates` checks `https://u.expo.dev/<project id>` at every launch, on the build's channel (`preview`, set in `eas.json`), and takes an update only if it was published for the build's **runtime version**. A downloaded update runs from the next cold start (close the app and open it again; a second time if it was downloading).

Each platform names the runtime of the builds people have installed, in `app.json`:

| Platform | `runtimeVersion` | Builds |
|---|---|---|
| iOS | `ios.runtimeVersion: "1.1.0"` | 1.1.0 (EAS build `dc6d3641`, commit `ff1fdc0`), with the volume-button module |
| Android | `android.runtimeVersion: "1.0.0"` | the 1.0.0 release APK (commit `43fd87f`), without it |

So one command, from `mobile-app/`, reaches every installed copy on both platforms:

```bash
npx eas update --channel preview --environment preview --message "…"
```

Its output lists one update per platform with its runtime (iOS 1.1.0, Android 1.0.0). It reaches the release APK too, so run `node test.js` and the smoke test first.

- **JavaScript only** goes over the air: `content.js`, `content.css`, `page-hook.js` (after `node scripts/build-app-blocker.js`) and everything under `src/`. JavaScript that uses a native module must work without it, as `AntiReelVolume` does, because the Android 1.0.0 build doesn't have it.
- **Native changes** (a native module, `app.json` settings that end up in the native project, the Expo SDK) need new builds. Give the platform a new `runtimeVersion` (and `expo.version`) when its new build can't run updates made for the old one; until everyone has installed the new build, publish each update for both runtimes (publish, change the platform's `runtimeVersion`, publish again).
- **The Android 1.1.0 build** (with the volume buttons, not built yet): its JavaScript still runs on 1.0.0, so it can keep `android.runtimeVersion: "1.0.0"`, and installed 1.0.0 APKs keep getting updates. Raise `android.versionCode` to 2 so it installs over 1.0.0. The module's Kotlin was compiled locally on 2026-12-19 (`expo prebuild -p android` in a copy, then `gradlew :antireel-volume:compileReleaseKotlin`, with Android Studio's JDK): no errors, no warnings of its own.
- Builds made before 2026-12-17's `expo-updates` addition, and the iOS 1.0.0 build (runtime 1.0.0 on iOS is no longer published to), get no further updates.

---

## Changing the blocker

`chrome-extension/content.js`, `content.css` and `page-hook.js` are the **only sources** of the blocker. The iPhone/Android app gets a generated copy. After changing any of them:

1. Regenerate the app bundle (from the repository root):

   ```bash
   node scripts/build-app-blocker.js
   ```

   `node scripts/build-app-blocker.js --check` only reports whether the bundle is current. `test.js` fails if it isn't.
2. Run the unit tests and the live smoke test (below).
3. Reload the extension on the extensions page. For the app, publish an update over the air ([Updates](#updates-over-the-air)); a new build is needed only for native changes ([iPhone](build-ios.md#7-rebuild-and-update), [Android](build-android.md#option-2-build-it-yourself-with-eas)).

**When Instagram changes its pages:** run the smoke test, signed in, to see which check fails. The chat player rules (`reelPlayers()`, `reelFrames()`) can't be checked live without opening someone's messages, and the app's full-screen player, sound and home-feed rules (`reelPlayers()`, `playerMenus()`, `openTappedReel()`, `wireAppExtras()`, `isSuggestedPost()`, `openFollowingInstead()`) need the signed-in phone site; the smoke test checks them on synthetic elements shaped like Instagram's. If reels move on again in the full-screen player, check which events Instagram's swipe listens to (it used pointer events on 2026-12-19). Re-check the findings in [How Instagram's pages behave](#how-instagrams-pages-behave) in DevTools. The hiding lives in `scan()`, `slotOf()` and `exploreGridBlocks()` in `content.js` and in `content.css`; the addresses in `classifyReelUrl()` and its two twins. If Instagram ever starts sending `/p/<id>/` to the Reels feed, the reel target must change in all three places (and the tests), or the redirects would loop.

---

## Tests

### Unit and configuration tests

From the repository root (needs `npm install` in `mobile-app/` first, for the TypeScript compiler and Expo's URL polyfill):

```bash
node test.js
```

It covers:

- **Redirect logic:** one table of 60 addresses, each with the extension's and the app's expected result, is checked against all three implementations: `rules.json` (applied like Chrome does, by priority, with the `allow` rule), `content.js`, and the app's `navigationPolicy.ts`. The app policy runs twice, with Node's `URL` and with `whatwg-url-minimum`, the `URL` implementation Expo installs on the device. The table includes the Reels feed with and without query and fragment, `/reels/<id>/` and `/reel/<id>/`, the audio page, profile Reels tabs, Instagram pages that look like usernames (`/explore/reels/`), addresses that must stay unchanged (posts, stories, Explore, messages; `/<user>/reel/<id>/` in the extension), and look-alike hosts.
- **App navigation policy:** allowed Instagram hosts, the link redirect, rejected sites (including facebook.com), blocked app schemes, sub-frame handling, pasted links.
- **Blocker runtime** in a simulated window, once with the extension's behaviour (`buildScript({ app: false })`) and once as the app's bundle: redirects on load, `pushState`, the stale `replaceState`, the Navigation API, `popstate`, link clicks (including "Original audio" in the feed), the redirect guard, the host check on other pages, and document start before `<html>` exists. For the app: `/reels/<id>/` stays, reel links and in-page navigations load it afresh, Instagram may rewrite the reel's own address but not move to another, and the load AntiReel starts is not cancelled; a load of plain `/` opens Following once (no reload loop), and the Home tab opens it in the page.
- **Configuration:**
  - `manifest.json`: MV3, minimal permissions, files exist, MAIN-world hook.
  - `rules.json`: ids, priorities, RE2 compatibility (no lookaround, backreferences or counted repetition), group references, exactly one `allow` rule.
  - `content.css`: no class selectors.
  - `app.json`: identity, EAS project link, exactly the three upload usage texts, strict ATS, no picture-in-picture or background audio, 1024 px opaque icon, the update runtime per platform (iOS 1.1.0, Android 1.0.0).
  - The volume-button module: one name in Swift, Kotlin and TypeScript, loaded as optional, and its event wired through `BrowserScreen.tsx` to the listener in `content.js`.
  - No stray EAS config at the repository root.
  - `eas.json`: internal-distribution preview profile.
  - Dependency versions against Expo's `bundledNativeModules.json`.
  - The WebView's security props.
  - The generated app bundle matches the extension sources.
  - Android: app identity, no runtime permissions, no backups, no cleartext, adaptive icons, APK build type, back button, re-injection and renderer-loss handling, and that iOS-only APIs sit behind an Android branch.

More checks for the app, run from `mobile-app/`:

```bash
npx tsc --noEmit
```

```bash
npx expo install --check
```

```bash
npx expo-doctor
```

```bash
npx expo export --platform ios --output-dir ../dist-check
```

The last one bundles the app with Metro into Hermes bytecode, which catches bundling errors without a cloud build. `dist-check/` is git-ignored; delete it afterwards.

### Live smoke test (real Instagram)

```bash
node scripts/chrome-smoke-test.js --brave
```

Drop `--brave` to use Google Chrome. For another Chromium build, set `CHROME_PATH` to its executable. Your normal browser profile is never touched.

**Logged out** (always): a throwaway headless profile with `chrome-extension/` loaded unpacked. It checks that every redirect rule fires before the page loads, then the in-page layer in a real browser: a `pushState` into the Reels feed, Instagram's stale `replaceState`, and a click on a Reels link. Then hiding rules on synthetic elements shaped like Instagram's: the chat reel player (shared reel kept with its buttons, later reels hidden, also ones that load later, a frame narrowed after the player appears already full width in the next painted frame, a player holding only the shared reel full width in its first painted frame; a chat's video messages and the same structure outside Messages untouched), a menu item with an empty badge, and a Reels link next to buttons (only the link is hidden). Then the **app bundle** runs without the extension, injected at document start with iPhone emulation, to approximate the app's WebView: its addresses (`/reels/<id>/` stays, `/reel/<id>/` and `/<user>/reel/<id>/` open it, a `pushState` into a reel loads it afresh), the same synthetic checks, and synthetic checks of the app's own rules: the full-screen player (only the first reel shown, its own menu kept, the "For you" menu hidden, a box holding a video snapping back, the comments sheet scrolling), the home feed (a load of `/` opens Following; posts with "Suggested for you" or a Follow button folded, others kept, also one whose caption starts with those words; a video started without a tap paused, a tapped one playing; neither on other pages), the sound (a tap on a sound button carries over to the next video, muting one stops that, `antireel:soundon`, a chat player's speaker button pressed), and a tap on a reel in a post (a single tap opens it full screen; the sound button and a double tap don't). This lane runs Chromium, not WebKit and not a phone.

**Signed in** (opt-in). Most of what AntiReel hides only exists for signed-in users, so this lane uses a test profile outside the repository (`ANTIREEL_PROFILE`, default `~/.antireel-brave-profile`). Sign in to it yourself once; the script never types credentials:

```bash
node scripts/chrome-smoke-test.js --brave --login
```

```bash
node scripts/chrome-smoke-test.js --brave --logged-in
```

In a visible window, it checks:

- **Home:** the Reels menu entry is hidden; the stories tray and feed posts stay; a reel in the feed plays inline.
- **Clicking a feed reel:** ends on `/p/<id>/`, with no Reels feed mounted and no next reel on scrolling.
- **Profile (@instagram):** the Reels tab is hidden, while the other tabs and the grid stay.
- **Stories:** a story highlight opens untouched. On desktop Instagram first asks *View as <you>?*; the script doesn't answer that for you.
- **Typed addresses:** `/instagram/reels/` and `/reels/` redirect.
- **Explore:** the grid is hidden, and search stays and finds results.
- **Phone width:** the bottom bar's Reels entry is hidden.

The lane is read-only. It never likes, follows, comments, posts or opens messages. It keeps one browser identity and waits about 8 seconds between page loads, because Instagram challenges sessions that look automated. If Instagram shows a security check, the lane stops and says so; solve it in the window yourself.

Results depend on what Instagram serves at the moment; a feed without a reel near the top is reported as "not exercised".

### Test results

- **Extension:** 193 unit and configuration tests, plus a live smoke test against real Instagram in Brave 1.99 (54 checks, all passing on 2026-12-17):
  - **logged out, throwaway profile:** every redirect rule fires before the page loads; in-page navigation, clicks and Instagram's stale Reels address are handled;
  - **signed in, test account:**
    - the Reels menu entry, the profile Reels tab and the Explore grid are hidden, with no empty gap left;
    - stories, feed posts and Explore search stay;
    - a reel in the feed plays inline;
    - clicking it opens only that reel, with no Reels feed behind it;
  - **hiding rules on synthetic Instagram-shaped elements:** the chat reel player keeps only the shared reel, at full width from the first painted frame, and buttons next to a Reels link stay.
- **Full screen and sound in the app** (2026-12-19): 212 unit tests now (both behaviours), and the live smoke test's 68 checks in Brave 1.99, all passing, the extension's signed-in lane among them. The app's script was also run on real Instagram, signed in, as the iPhone web view at the app's size:
  - turning one feed reel's sound on gave every later reel sound as it started, with Instagram's own speaker icon matching;
  - a tap on a reel in the feed, on a post page and in a profile's grid opened that reel full screen, with sound;
  - there, one of the six reels Instagram loads was shown, the "For you" menu was hidden, and a swipe, a scroll and the arrow key all left the reel in place; the comments opened and scrolled;
  - a reel sent in a chat still opened locked, with its speaker icon matching the sound;
  - Back returned to the feed (at its top).

  Not covered by these checks: stories with the sound turned on.
- **The calmer home feed and the volume buttons** (2026-12-19): 216 unit tests and 74 smoke checks in Brave 1.99, all passing. On real Instagram, signed in, as the iPhone web view:
  - loading the home feed opened Following, with the arrow back to For you; Instagram's Home button opened Following without a reload, and on Following scrolled back to the top;
  - no feed video played on its own while scrolling: each showed a still under Instagram's play icon. A tap on one opened that reel full screen, playing;
  - For you hid 8 of 13 posts (every one marked suggested or with a Follow button) and showed every other post; with the hidden posts folded rather than removed, Instagram's feed kept its layout (no blank screens while scrolling).

  The iPhone app 1.1.0 was built with EAS (its volume-button module compiled without warnings); the module's Android side compiles too (Gradle, locally), but isn't in an Android build yet. The new feed and the volume buttons were then used in the installed app on a real iPhone, and work there.
- **App blocker** (the same script the phone apps inject): the same unit tests, and the smoke test's iPhone-emulation lane on real Instagram. Instagram's page accepts its stylesheet, and the redirects work at document start. A reel shared in a chat was checked against Instagram's live player as the iPhone web view at the app's size (393 × 700 points, also with the keyboard's height taken away): the shared reel fills the width and keeps its sound, like, comment and share buttons, and nothing scrolls on.
- **Android app:** the release APK on the Android Studio emulator (Pixel 9 Pro, Android 17), signed out: first-run notice, bottom bar, blocked app links, Back button, error panel and *Try again*. Over-the-air updates: a published update was downloaded on the next launch and running from the launch after that. Signed-in use, including uploads, has not been tested on Android yet. See [Android emulator testing](#android-emulator-testing).
- **iPhone app, chat reels:** built with EAS and installed on an iPhone. In the first builds, a reel shared in a chat first lost its buttons and scrolled on to more reels; with that fixed, Instagram's frame still cut off the right side (a black stripe over the buttons, as Instagram's own page does at that size). The next build widened it, but only once Instagram had loaded the following reels, a few seconds in. Since then it is widened before it is first drawn (checked frame by frame on the live player: no frame with the stripe).

### Android emulator testing

The 1.0.0 release APK (EAS build of commit `08fe981`: 68.4 MB, `minSdkVersion` 24, `targetSdkVersion` 36, only the INTERNET permission besides Android's own receiver permission) was installed with `adb install` on the Android Studio emulator *Pixel 9 Pro*, Android 17 (API 37), Android System WebView 151, on 2026-12-17. The final 1.0.0 build (commit `43fd87f`) differs from it in the blocker's chat-player rules, which signed-out pages don't reach, in `expo-updates`, which adds the `ACCESS_NETWORK_STATE` permission, and in the icons (the "no" sign in Instagram's gradient). Signed out:

| Check | Result |
|---|---|
| First launch | First-run notice; Instagram's cookie dialog behind it ("Decline optional cookies" works) |
| Bottom bar | Home, Messages, Search and Profile, evenly spaced. The first build left an empty slot where Reels was (the item holds an empty badge next to the link); fixed in `slotOf()` and checked again |
| Instagram's "Open Instagram" button | "Link not opened"; no other app starts |
| *More → Open Instagram link…* with a `/reels/<id>/` link | Loads; signed out, Instagram covers the reel with a "watch in the app" wall, so the landing page could not be confirmed here (the unit tests and the smoke test cover the redirect) |
| Back button | Goes back one page; on the first page the app closes |
| Airplane mode, then Reload | Error panel with the reason, *Try again* and *Instagram home* |
| *Try again* once back online | The first builds loaded nothing when the failed page was not the start page: react-native-webview skips a source whose URL equals the page the WebView shows, which after a failure is the failed URL. Fixed (a new WebView key for every such load) and checked on the login page |

**Over-the-air update**, with the APK of commit `106ef71` (the final build differs only in the icons): the first launch checked `u.expo.dev` and found no update (logcat tag `dev.expo.updates`: *No update available*). After `npx eas update --channel preview` (runtime 1.0.0), the next launch reported *CheckCompleteAvailable* and *DownloadCompleteWithUpdate*; the launch after that ran it (Expo's `npx eas update:insights` for the update group: 1 Android launch, 0 failed).

Not tested on Android: anything signed in (feed, stories, chat reels, uploads), because the emulator was not signed in to Instagram. Those were checked in Brave (extension and the app bundle) and, for chat reels, against Instagram's live player as the iPhone web view.

---

## Manual test checklist

Sign in first. *Expected* applies to both columns unless noted.

| # | Test | Extension (Chrome or Brave) | App (iPhone / Android) | Expected |
|---|---|---|---|---|
| 1 | **Feed reels** | Scroll the home feed to a reel | Same | Extension: it plays inline; sound can be turned on. App: the feed opens on Following (arrow at the top to For you); no video starts on its own, each shows a still frame; For you shows no "Suggested for you" posts and no Follow buttons; Instagram's Home button returns to Following |
| 1a | **App only: sound** | n/a | Turn a full-screen reel's sound on, then open another; or press a volume button (iPhone 1.1.0) | The next reels play with sound, until you mute one. A volume press turns the playing reel's sound on (not at full volume: press volume down there) |
| 2 | **Tap a feed reel** | Click the reel's video | Tap the reel's video or its date | Extension: only that reel opens (`/p/<id>/`) with comments; scrolling never moves on to another reel. App: it opens full screen (`/reels/<id>/`) with sound if it was on; like, comment, share and its menu work; a swipe up does nothing; no "For you" menu at the top; a double tap in the feed likes the post and stays there |
| 3 | **Stories** | Open a story from the tray, tap through | Same | Stories advance as usual |
| 4 | **Reels tab** | Look at the side menu; type `instagram.com/reels/` | Look at the bottom bar | No Reels entry; the address opens the home feed |
| 5 | **A Reels-feed link** | Open `https://www.instagram.com/reels/<id>/` | *More → Open Instagram link…*, paste one | Extension: opens `/p/<id>/`. App: opens that reel full screen, locked as in test 2 |
| 6 | **A reel shared in Messages** | Open a reel someone sent you | Same | Extension: only that reel opens (`/p/<id>/`). App: Instagram's player shows only that reel across the full width, with no black stripe on the right; sound, like, comment, share and reply work, and scrolling doesn't move on |
| 7 | **Profile** | Open any profile; tap a reel in its grid | Same | No Reels tab; `instagram.com/<name>/reels/` opens the profile. The reel opens alone (extension: its post page; app: full screen, locked) |
| 8 | **Explore** | Open Explore; search for something | Same | Search box and results work; no suggestions grid, nothing playing |
| 9 | **Back / Forward / Reload** | Browser buttons after 2 to 3 navigations | Toolbar buttons and edge swipes (iPhone) | Back/Forward move through history (disabled at the ends in the app); Reload reloads with the spinner; Home opens the feed |
| 10 | **Links to other sites** | Click a link in a bio | Same | Browser: opens normally (the extension only acts on Instagram). App: prompt naming the real site, with *Stay here* / *Open in Safari* (Android: *Open in browser*); nothing opens on its own |
| 11 | **App only: links to other apps** | n/a | Tap an "Open app" / `instagram://` link, if Instagram shows one | "Link not opened"; no other app opens |
| 12 | **App only: uploads** | n/a | Start a new post or send a photo in a message, then cancel | The picker opens (iPhone: *Take Photo or Video* asks for camera access once); the app doesn't close |
| 13 | **App only: errors** | n/a | Airplane mode, then Reload | Error panel with the reason and *Try again*; the page is not shown as loaded |
| 14 | **App only: first-run notice** | n/a | First launch; later via *More → About Reels blocking* (Android: *More → About*) | Explains that blocking works only inside this app |
| 15 | **Android only: Back button** | n/a | Open 2 to 3 pages, press Back (button or gesture) | Goes back one page each time; on the first page the app closes |

---

## Icons

The icons are original artwork (a film strip with a play mark under a "no" sign in Instagram's colour gradient), drawn by a script:

```bash
python scripts/generate-icons.py
```

This needs Pillow (`pip install pillow`) and writes `chrome-extension/icons/icon{16,32,48,128}.png`, `mobile-app/assets/icon.png` (1024 px, no alpha), `mobile-app/assets/splash-icon.png`, and the Android adaptive icon layers `adaptive-icon.png` (symbol inside the safe zone) and `adaptive-icon-monochrome.png` (themed icon). The PNGs are committed, so you only need it if you change the artwork.
