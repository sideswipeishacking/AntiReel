# Privacy, limits and testing

The fine print behind the [README](../README.md): what AntiReel stores, what it cannot do, and what has been tested.

## Privacy

None of the parts collects, stores or sends any data, and none contains analytics.

- **Extension:** one permission, *Read and change your data on instagram.com, www.instagram.com and m.instagram.com*. No background worker, no storage, no network requests of its own. It does nothing on any other website.
- **Phone apps:** no location, contacts, tracking or notifications. On iPhone, Instagram's upload picker can use the **camera, microphone and photo library**; iOS asks you the first time, and never otherwise. On Android the app has no camera, microphone or storage permission at all: uploads go through Android's own picker. The only permissions are network access and seeing whether the phone is online (for updates), and app backups are off. The only thing the apps store themselves is whether you have dismissed the first-run notice. The app's code, the blocker included, is bundled in the app. At each launch the app asks Expo's update server (`u.expo.dev`) whether there is a newer version of that code for its app version; the request carries the platform, the app version, the update channel and a random ID per install, which Expo uses to count installs. A downloaded update takes effect the next time the app starts.

Instagram itself sees your activity as it would in any browser.

## Limitations

- **Only where it is installed.** The extension works only in the browser profile where you loaded it. The apps filter only their own built-in browser (they cannot change the official Instagram app).
- **Instagram's own limits in a built-in browser.** No push notifications (a web view gets none). "Continue with Facebook" sign-in doesn't work, because the app never opens facebook.com; sign in with your Instagram username and password. Instagram may ask for a security check (a code by email, a captcha) on a new sign-in, as it does in any new browser.
- **Instagram changes its pages.** Hiding the Reels menu entry, the profile tab and the Explore grid relies on Instagram's current page structure. A redesign can let one of them show again until the blocker is updated. The Reels feed itself stays blocked regardless: its addresses are redirected no matter how the page looks.
- **Opening a reel reloads the page.** When you tap a reel, AntiReel loads its own page rather than letting Instagram open the Reels feed, so going back to your feed starts it from the top.
- **Full screen in the app:** if AntiReel turned a reel's sound on for you, your first tap on the video leaves the sound on (Instagram's page still thinks it is muted); the second tap mutes it. Instagram's phone site has no seek bar, so you can't jump within a reel.
- **Volume buttons:** iPhone only for now (the Android app gets them with its next build). At full volume, volume up changes nothing, so nothing notices the press: press volume down instead.
- **Suggested posts** are recognised by Instagram's English labels ("Suggested for you", a "Follow" button). With Instagram in another language they stay in For you; Following never has them.

## What AntiReel does not do

- It does not use Instagram's API, does not get around sign-in, security checks or other access controls, and does not change the browser's user agent. It works on Instagram's ordinary web pages.
- It does not like, follow, post or read anything on your behalf. It only hides and redirects.
- If Instagram restricts something inside the apps' built-in browser, the app shows that limitation instead of working around it.

## What has been tested

| Part | Tested |
|---|---|
| **All parts** | 216 unit and configuration tests; a live smoke test of 74 checks against real Instagram in Brave 1.99, logged out and signed in (2026-12-19) |
| **Browser extension** | In Brave. Google Chrome and other Chromium browsers should work but are not tested |
| **iPhone app** | 1.1.0, installed and in use on a real iPhone |
| **Android app** | 1.0.0, on the Android Studio emulator, signed out only. Signed-in use, uploads and the 1.1.0 volume buttons are not tested on Android yet |

What each check covers, and how to run them: [docs/development.md](development.md#tests).
