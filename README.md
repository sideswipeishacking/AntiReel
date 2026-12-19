# AntiReel

**Block the Instagram Reels feed in your desktop browser, on Android and on iPhone, and keep the rest of Instagram.**

The Reels feed is the endless swipe from one reel to the next. AntiReel removes it and leaves everything else as it is:

| | With AntiReel |
|---|---|
| **Stories** | Work as usual |
| **Home feed** (phone app) | Opens on **Following**: the accounts you follow, newest first. *For you* is one tap away (the arrow at the top), and Instagram's Home button leads back to Following. Suggested posts from accounts you don't follow are hidden, in For you too |
| **Reels in your home feed** | In the phone app they don't start on their own: each shows a still frame, and a tap opens it full screen. In the browser extension they play right there in the feed, as usual |
| **Tapping a reel** (in the feed, a message, a profile, a story's "Watch full reel") | Opens **only that reel**. There is no next reel to swipe to. In the phone app it opens **full screen** in Instagram's own player, with sound, like, comment, share and its menu, locked to that one reel (a swipe does nothing); a reel sent in a chat opens the same way, with reply. In the browser extension it opens the reel's post page, with its comments |
| **Sound** (phone app) | Once you turn the sound on for one video, the videos after it play with sound too (in a chat and full screen), until you mute one again. On iPhone (app 1.1.0) a press of a volume button turns the sound on too, as in Instagram's own app |
| **Reels tab** (`instagram.com/reels/`) | Gone from the menu; the address opens your home feed |
| **A profile's Reels tab** | Hidden; `instagram.com/<name>/reels/` opens the profile |
| **Explore** | Search works; the grid of suggested posts and reels is hidden |
| **Posts, profiles, messages, notifications** | Untouched |

AntiReel comes in three parts that share one blocker:

| Part | What it is | Where it blocks Reels |
|---|---|---|
| **Browser extension** ([`chrome-extension/`](chrome-extension)) | Manifest V3 extension, loaded unpacked | instagram.com in desktop **Brave** and **Google Chrome** (other Chromium browsers should work but are untested) |
| **Android app** ([`mobile-app/`](mobile-app)) | Expo / React Native app with its own built-in Instagram browser. **[Download the APK](https://github.com/sideswipeishacking/AntiReel/releases/latest)** | Instagram opened **inside the AntiReel app** |
| **iPhone app** ([`mobile-app/`](mobile-app)) | The same app, built for iOS. Build it yourself (Apple requires a developer account) | Instagram opened **inside the AntiReel app** |

> [!IMPORTANT]
> **The phone apps only filter Instagram inside the app itself.** They cannot change the official Instagram app, Safari, Chrome or other browsers. Neither iOS nor Android lets an app change other apps. To actually lose the Reels feed on your phone, use AntiReel **instead of** the Instagram app: delete the Instagram app, or at least move it off your home screen.

---

## Quick start

### Browser extension (Brave, Chrome)

1. Get the files: `git clone https://github.com/sideswipeishacking/AntiReel.git`, or use **Code → Download ZIP** on GitHub and unzip it somewhere permanent.
2. Open `brave://extensions` (Brave) or `chrome://extensions` (Chrome).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the **`chrome-extension`** folder (the one that contains `manifest.json`).
5. Reload any Instagram tabs you already had open.

There is no button or popup; it simply works on instagram.com. The full guide covers other browsers, updating, removing and troubleshooting: **[docs/browser-extension.md](docs/browser-extension.md)**.

### Android app

1. On your Android phone (Android 7.0 or newer), download **[AntiReel-android.apk](https://github.com/sideswipeishacking/AntiReel/releases/latest/download/AntiReel-android.apk)** from the latest [release](https://github.com/sideswipeishacking/AntiReel/releases/latest).
2. Open it and allow your browser or Files app to install it when Android asks.
3. Open **AntiReel** and sign in to Instagram with your username and password.

Fixes to the blocker arrive over the air: the app downloads them when it starts and uses them from the next start.

It isn't on the Play Store, so Android treats it as an "unknown app"; Play Protect may ask you to confirm. The full guide covers checking the download, updating, building your own APK with Expo's cloud, trying it in the Android Studio emulator, and troubleshooting: **[docs/build-android.md](docs/build-android.md)**.

### iPhone app

Apple only lets you install apps outside the App Store on devices registered to a paid developer account, so there's no download: you build it yourself in Expo's cloud (EAS Build) and install it on your own iPhone. **No Mac is needed.**

You need a **paid Apple Developer Program membership**, a free **Expo account**, **Node.js 20+** and an **iPhone on iOS 16.4 or later**.

```bash
npm install -g eas-cli
```

```bash
git clone https://github.com/sideswipeishacking/AntiReel.git
cd AntiReel/mobile-app
npm install
npx eas login
```

Then point the project at your own Expo account and bundle ID, register your iPhone, build and install. Every step is in **[docs/build-ios.md](docs/build-ios.md)**.

---

## Documentation

| Guide | What's in it |
|---|---|
| **[Browser extension](docs/browser-extension.md)** | Install in Brave, Chrome and other Chromium browsers, check it works, permissions, update, remove, troubleshooting |
| **[Android app](docs/build-android.md)** | Install the APK, build your own with EAS (or locally), test in the Android Studio emulator, use the app, permissions, troubleshooting |
| **[iPhone app](docs/build-ios.md)** | Compile it yourself with EAS, install it with Developer Mode, use the app, rebuild, troubleshooting |
| **[Development](docs/development.md)** | How Instagram's pages behave, how the blocker works, app internals, project layout, tests, live smoke test, manual checklist, fixing it after Instagram changes |

---

## What AntiReel does not do

- It does not use Instagram's API, does not get around sign-in, security checks or other access controls, and does not change the browser's user agent. It works on Instagram's ordinary web pages.
- It does not like, follow, post or read anything on your behalf. It only hides and redirects.
- If Instagram restricts something inside the apps' built-in browser, the app shows that limitation instead of working around it.

## Privacy

None of the parts collects, stores or sends any data, and none contains analytics.

- **Extension:** one permission, *Read and change your data on instagram.com, www.instagram.com and m.instagram.com*. No background worker, no storage, no network requests of its own. It does nothing on any other website.
- **Phone apps:** no location, contacts, tracking or notifications. On iPhone, Instagram's upload picker can use the **camera, microphone and photo library**; iOS asks you the first time, and never otherwise. On Android the app has no camera, microphone or storage permission at all: uploads go through Android's own picker. The only permissions are network access and seeing whether the phone is online (for updates), and app backups are off. The only thing the apps store themselves is whether you have dismissed the first-run notice. The app's code, the blocker included, is bundled in the app. At each launch the app asks Expo's update server (`u.expo.dev`) whether there is a newer version of that code for its app version; the request carries the platform, the app version, the update channel and a random ID per install, which Expo uses to count installs. A downloaded update takes effect the next time the app starts.

Instagram itself sees your activity as it would in any browser.

## Limitations

- **Only where it is installed.** The extension works only in the browser profile where you loaded it. The apps filter only their own built-in browser (see the note at the top).
- **Instagram's own limits in a built-in browser.** No push notifications (a web view gets none). "Continue with Facebook" sign-in doesn't work, because the app never opens facebook.com; sign in with your Instagram username and password. Instagram may ask for a security check (a code by email, a captcha) on a new sign-in, as it does in any new browser.
- **Instagram changes its pages.** Hiding the Reels menu entry, the profile tab and the Explore grid relies on Instagram's current page structure. A redesign can let one of them show again until the blocker is updated. The Reels feed itself stays blocked regardless: its addresses are redirected no matter how the page looks.
- **Opening a reel reloads the page.** When you tap a reel, AntiReel loads its own page rather than letting Instagram open the Reels feed, so going back to your feed starts it from the top.
- **Full screen in the app:** if AntiReel turned a reel's sound on for you, your first tap on the video leaves the sound on (Instagram's page still thinks it is muted); the second tap mutes it. Instagram's phone site has no seek bar, so you can't jump within a reel.
- **Volume buttons:** iPhone only for now (the Android app gets them with its next build). At full volume, volume up changes nothing, so nothing notices the press: press volume down instead.
- **Suggested posts** are recognised by Instagram's English labels ("Suggested for you", a "Follow" button). With Instagram in another language they stay in For you; Following never has them.

## What has been tested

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

  Not tested yet: the iPhone and Android web views themselves (Instagram could behave differently there), and stories with the sound turned on.
- **The calmer home feed and the volume buttons** (2026-12-19): 216 unit tests and 74 smoke checks in Brave 1.99, all passing. On real Instagram, signed in, as the iPhone web view:
  - loading the home feed opened Following, with the arrow back to For you; Instagram's Home button opened Following without a reload, and on Following scrolled back to the top;
  - no feed video played on its own while scrolling: each showed a still under Instagram's play icon. A tap on one opened that reel full screen, playing;
  - For you hid 8 of 13 posts (every one marked suggested or with a Follow button) and showed every other post; with the hidden posts folded rather than removed, Instagram's feed kept its layout (no blank screens while scrolling).

  The iPhone app 1.1.0 was built with EAS (its volume-button module compiled without warnings); the module's Android side compiles too (Gradle, locally), but isn't in an Android build yet. Not tested yet: the volume buttons on a real iPhone, and the new feed in the phones' own web views.
- **App blocker** (the same script the phone apps inject): the same unit tests, and the smoke test's iPhone-emulation lane on real Instagram. Instagram's page accepts its stylesheet, and the redirects work at document start. A reel shared in a chat was checked against Instagram's live player as the iPhone web view at the app's size (393 × 700 points, also with the keyboard's height taken away): the shared reel fills the width and keeps its sound, like, comment and share buttons, and nothing scrolls on.
- **Android app:** the release APK on the Android Studio emulator (Pixel 9 Pro, Android 17), signed out: first-run notice, bottom bar, blocked app links, Back button, error panel and *Try again*. Over-the-air updates: a published update was downloaded on the next launch and running from the launch after that. Signed-in use, including uploads, has not been tested on Android yet. See [docs/development.md](docs/development.md#android-emulator-testing).
- **iPhone app:** built with EAS and installed on an iPhone. There, a reel shared in a chat first lost its buttons and scrolled on to more reels; with that fixed, Instagram's frame still cut off the right side (a black stripe over the buttons, as Instagram's own page does at that size). The next build widened it, but only once Instagram had loaded the following reels, a few seconds in. This version widens it before it is first drawn (checked frame by frame on the live player: no frame with the stripe).

Details and commands: [docs/development.md](docs/development.md#tests).

## License

[MIT](LICENSE).

AntiReel is not affiliated with, endorsed by or sponsored by Instagram or Meta. Instagram and Reels are trademarks of Meta Platforms, Inc.
