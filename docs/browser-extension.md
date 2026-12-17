# Browser extension: install and use

The extension in [`chrome-extension/`](../chrome-extension) blocks the Instagram Reels feed on `www.instagram.com`. Stories, your home feed (including the reels in it, which play there as usual), posts and messages are left alone. Opening a reel shows only that reel, never the endless Reels feed. It is a standard Manifest V3 extension that you load "unpacked" from a folder on your computer. It is not in the Chrome Web Store.

**Contents:** [Supported browsers](#supported-browsers) · [1. Get the files](#1-get-the-files) · [2. Load the extension](#2-load-the-extension) · [3. Check that it works](#3-check-that-it-works) · [Permissions and privacy](#permissions-and-privacy) · [Update](#update) · [Turn off or remove](#turn-off-or-remove) · [Troubleshooting](#troubleshooting) · [How it works](#how-it-works)

---

## Supported browsers

| Browser | Status |
|---|---|
| **Brave** (desktop) | Tested with the live smoke test (see [development.md](development.md#live-smoke-test-real-instagram)) |
| **Google Chrome** (desktop) | Should work: same extension engine. Not tested against live Instagram |
| Microsoft Edge, Vivaldi, Opera and other Chromium browsers | Should work: Chromium 111 or newer. **Not tested** |
| Firefox, Safari | Not supported |
| Any browser on a phone or tablet | Not supported. On a phone, use the AntiReel app for [Android](build-android.md) or [iPhone](build-ios.md) |

---

## 1. Get the files

Choose one:

- **With git** (makes updating easy):

  ```bash
  git clone https://github.com/sideswipeishacking/AntiReel.git
  ```

- **Without git:** on the repository page, click the green **Code** button → **Download ZIP**, then unzip it.

Put the folder somewhere permanent, for example `Documents\AntiReel`. **Do not delete or move it after installing:** the browser loads the extension from this folder every time it starts. If the folder disappears, the extension stops working and the extensions page shows an error.

The folder you will select in the next step is `AntiReel/chrome-extension`, the one that contains `manifest.json`.

---

## 2. Load the extension

### Brave

1. Type `brave://extensions` into the address bar and press Enter.
2. Turn on **Developer mode** with the switch in the top-right corner.
3. Click **Load unpacked**.
4. Select the **`chrome-extension`** folder inside `AntiReel` and confirm.
5. The card **AntiReel - Reels blocker for Instagram** appears. Make sure its switch is on.
6. Reload any Instagram tabs that were already open.

Brave Shields can stay on; nothing Brave-specific is needed. **Each Brave profile has its own extensions:** if you use several profiles, load it in each one.

### Google Chrome

The same steps on `chrome://extensions`: **Developer mode** (top right) → **Load unpacked** → select `chrome-extension` → reload Instagram tabs. Chrome profiles also each need their own install.

### Other Chromium browsers (not tested)

| Browser | Extensions page | Developer mode switch |
|---|---|---|
| Microsoft Edge | `edge://extensions` | left sidebar |
| Vivaldi | `vivaldi://extensions` | top right |
| Opera | `opera://extensions` | top right |

Then **Load unpacked** → `chrome-extension`, as above.

### No toolbar button needed

AntiReel has no popup, settings page or toolbar button. It runs automatically on Instagram pages. You don't need to pin it.

### Private / incognito windows

Browsers turn extensions off in private windows by default. To use AntiReel there too: open the extensions page → **Details** on the AntiReel card → turn on **Allow in Private** (Brave) or **Allow in Incognito** (Chrome).

---

## 3. Check that it works

1. Open <https://www.instagram.com> and sign in. The side menu has no **Reels** entry. Stories and your feed look as usual, and reels in the feed play there.
2. Click a reel in your feed (its picture or its date). Only that reel opens, with its comments; there is no next reel to scroll to.
3. Type `instagram.com/reels/` into the address bar. You land on your home feed.
4. Open a profile. It has no **Reels** tab; `instagram.com/<name>/reels/` opens the profile itself.
5. Open **Explore** (the search entry). The search box works; the grid of suggested posts and reels under it is gone.

If something still shows, reload the tab first, then see [Troubleshooting](#troubleshooting).

---

## Permissions and privacy

When you load it, the browser lists a single permission:

> Read and change your data on instagram.com, www.instagram.com and m.instagram.com

That is what lets the extension hide the Reels entry points and redirect Reels addresses on Instagram. It does not run on any other website.

The extension has no background worker, no storage and no network access of its own. It sends nothing anywhere, collects nothing and contains no analytics. Everything it runs is in `chrome-extension/`: `manifest.json`, `rules.json`, `page-hook.js`, `content.js` and `content.css` (plus the icons). You can read all of it before loading it.

---

## Update

1. Get the new version:
   - with git, run `git pull` inside the `AntiReel` folder;
   - with a ZIP, download it again and replace the old folder's contents, **keeping the same location**.
2. On the extensions page, click the **reload** icon (↻) on the AntiReel card.
3. Reload your Instagram tabs.

---

## Turn off or remove

- **Pause:** flip the switch on the AntiReel card off. Flip it on again to resume.
- **Remove:** click **Remove** on the card. After that you can delete the `AntiReel` folder.

---

## Troubleshooting

| Problem | What to do |
|---|---|
| *Manifest file is missing or unreadable* when loading | You selected the wrong folder. Select `AntiReel/chrome-extension`, the folder that contains `manifest.json`, not `AntiReel` itself. |
| The Reels entry still shows in a tab that was open before you installed | Reload the tab. |
| The extension shows an error or disappeared after you moved the folder | Remove it and **Load unpacked** again from the new location. |
| It works in one profile or window but not another | Extensions are per profile, and off in private windows by default. See [Load the extension](#2-load-the-extension) and [Private / incognito windows](#private--incognito-windows). |
| A Reels entry or the Explore grid appears again after Instagram changed its design | [Update](#update) the extension. If it still happens, open an issue with the page address and a screenshot. The Reels feed itself stays blocked: its addresses are redirected no matter how the page looks. |

---

## How it works

| Situation | Handled by |
|---|---|
| Full page load of `/reels/`, `/reels/<id>/` or `/<name>/reels/` (typed address, link from another site, reload) | `rules.json`: `declarativeNetRequest` redirects before the page loads |
| Instagram switching to the Reels feed without reloading the page | `page-hook.js` sees `history.pushState`; `content.js` cancels it and opens the single reel (or the home feed) |
| Instagram writing an old Reels address over the page you just went to (it does this after you leave Reels) | `content.js` skips that `history.replaceState` call instead of redirecting, so you stay where you are |
| A normal click on a Reels link | `content.js` opens the single reel instead. Ctrl/Cmd/middle clicks are left alone; the new tab is redirected by `rules.json` |
| The Reels menu entry, a profile's Reels tab, the Explore grid | `content.css` hides the Reels link before it paints; `content.js` hides the menu item, the tab and the grid as Instagram adds them (throttled, at most one scan every 250 ms, no polling) |

More detail is in [development.md](development.md#how-the-blocker-works).
