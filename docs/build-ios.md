# Build the iPhone app yourself

AntiReel for iPhone is an Instagram browser without the Reels feed: stories, your feed (its reels play inline), posts, profiles and messages work, a tapped reel opens on its own, and the Reels tab is gone. It is not on the App Store. You compile it in Expo's cloud with **EAS Build** and install it on your own iPhone through **internal distribution** (Apple's "ad hoc" signing for registered devices). This guide goes from a fresh clone to the app running on your phone. **No Mac is needed:** everything below works from Windows, macOS or Linux.

> [!IMPORTANT]
> The app filters Instagram **only inside its own built-in browser**. The official Instagram app, Safari and other browsers keep showing the Reels feed; iOS gives apps no way to change them. Use AntiReel instead of the Instagram app, and delete the Instagram app (or move it off your home screen).

**Contents:** [What you need](#what-you-need) · [1. Get the code](#1-get-the-code) · [2. Install dependencies](#2-install-dependencies) · [3. Make the project yours](#3-make-the-project-yours) · [4. Register your iPhone](#4-register-your-iphone) · [5. Build](#5-build) · [6. Install on the iPhone](#6-install-on-the-iphone) · [7. Rebuild and update](#7-rebuild-and-update) · [Using the app](#using-the-app) · [Troubleshooting](#troubleshooting) · [Without a paid Apple membership](#without-a-paid-apple-membership-mac-only-not-tested)

---

## What you need

| | Notes |
|---|---|
| **Apple Developer Program membership** | The paid membership (individual or organization): <https://developer.apple.com/programs/>. A free Apple ID cannot create the ad hoc provisioning profile this guide uses. |
| **Expo account** | Free: <https://expo.dev/signup>. The free plan includes a limited number of cloud builds per month, which is plenty for this. |
| **iPhone** | iOS **16.4 or later** (the minimum for Expo SDK 58). |
| **Computer** | Windows, macOS or Linux with **Node.js 20 or newer** (current LTS recommended) and npm, plus **git**. Tested on Windows 11 with Node 22.19 and npm 11.6. |
| **EAS CLI** | Expo's build tool, installed once (tested with 28.4.0):<br>`npm install -g eas-cli` |

Plan on 30 to 60 minutes the first time. Most of it is waiting for the cloud build.

### The one rule: run `npx eas` inside `mobile-app/`

`mobile-app/` is the Expo project (the same one builds the [Android app](build-android.md)). EAS treats the folder you run it from (or the nearest folder above it that has a `package.json`) as the project. Run from the repository root, it finds the root `package.json`, which has no Expo in it. It then writes stray `app.json`/`eas.json` files at the root and fails with *Cannot find 'expo-modules-autolinking'* or *The module 'expo' is not installed*. So:

```bash
cd AntiReel/mobile-app
```

and run every `npx eas …` command from there.

---

## 1. Get the code

```bash
git clone https://github.com/sideswipeishacking/AntiReel.git
cd AntiReel/mobile-app
```

**Why git matters:** EAS uploads the **git repository that contains the project**: its working tree, minus everything in `.gitignore` (`node_modules`, generated `ios/`/`android/` folders). Uncommitted changes are included, so you don't have to commit before building. With a clone, that repository is exactly this project (about 1 MB).

If you downloaded the ZIP instead, turn the unzipped `AntiReel` folder into its own repository before building, so EAS doesn't pick up a repository around it (or ask to create one):

```bash
cd AntiReel
git init
git add -A
git commit -m "AntiReel"
cd mobile-app
```

---

## 2. Install dependencies

Inside `mobile-app/`:

```bash
npm install
```

Optional checks (they should all pass):

```bash
npx tsc --noEmit
```

```bash
npx expo-doctor
```

The app uses Expo SDK 58, React Native 0.88.2, React 19.3.0 and `react-native-webview` 14.0.1. All versions are the ones Expo SDK 58 pins.

---

## 3. Make the project yours

`mobile-app/app.json` in this repository points at the maintainer's Expo project and Apple bundle ID. You can't build into someone else's Expo project, and a bundle ID belongs to one Apple team, so change three things in **`mobile-app/app.json`**:

| Field | Change |
|---|---|
| `expo.owner` | **Delete** this line. `eas init` adds your own account. |
| `expo.extra.eas.projectId` | **Delete** the whole `"extra": { … }` block. `eas init` creates a new project and adds its ID. |
| `expo.updates` | **Delete** the whole `"updates": { … }` block: it points at the maintainer's update server. To publish updates of your own, run `npx eas update:configure` after `eas init` (below). |
| `expo.ios.bundleIdentifier` | Set your own reverse-domain ID, for example **`com.yourname.antireel`**. Use letters, digits, hyphens and dots only. It must be unique across all of Apple. |

After editing, the top of the file looks like this (with your bundle ID), and the file ends right after the `plugins` list:

```json
{
  "expo": {
    "name": "AntiReel",
    "slug": "antireel",
    "version": "1.1.0",
    ...
    "ios": {
      "bundleIdentifier": "com.yourname.antireel",
      ...
```

Then log in and create your EAS project:

```bash
npx eas login
```

```bash
npx eas init
```

`eas init` asks which account to use and whether to create the project `antireel`. Answer yes, and it writes the new project ID (and owner) back into `app.json`.

Optionally, to send fixes to your installed app over the air later ([step 7](#7-rebuild-and-update)):

```bash
npx eas update:configure
```

It adds your project's update URL to `app.json` and the `preview` channel to `eas.json`. If it also repeats entries in `android.blockedPermissions`, delete the repeats (`node test.js` reports them).

Leave the rest of `app.json` as it is. In particular, keep:

- `ios.config.usesNonExemptEncryption: false`: the app uses only standard HTTPS, so EAS doesn't ask about export compliance;
- `ios.infoPlist.NSAppTransportSecurity: { NSAllowsArbitraryLoads: false }`: strict App Transport Security, so plain-HTTP loads stay blocked;
- the camera, microphone and photo-library texts in `ios.infoPlist`: Instagram's upload picker offers **Take Photo or Video**, and iOS closes an app that uses the camera without such a text.

---

## 4. Register your iPhone

Ad hoc builds only install on iPhones registered with your Apple team. Register each device once:

```bash
npx eas device:create
```

1. Log in to your Apple account if asked, and pick your team.
2. Choose **Website**. The CLI shows a link and a QR code.
3. On the **iPhone**, open the link (or scan the QR code with the Camera app) in **Safari**, and allow the configuration profile to download.
4. On the iPhone, open **Settings → General → VPN & Device Management**, tap the downloaded profile and install it. It only sends the device's identifier (UDID) to register it; it changes nothing else.

Check that it worked:

```bash
npx eas device:list
```

---

## 5. Build

```bash
npx eas build --platform ios --profile preview
```

The `preview` profile in `eas.json` makes an **internal-distribution build for real devices** (not the simulator).

The first build asks for signing credentials. Expect these prompts, in this order:

1. **"Do you want to log in to your Apple account?"** → `Y`. Enter your Apple ID, password and the two-factor code. The password goes to Apple and is not stored on Expo's servers. Later builds can reuse the saved session.
2. **Team:** pick your team if you belong to several.
3. **Bundle identifier:** registered with Apple automatically.
4. **Distribution certificate:** let EAS **generate a new Apple Distribution Certificate** (or reuse one you already have).
5. **Devices for the ad hoc provisioning profile:** select your iPhone with <kbd>Space</kbd>, then press <kbd>Enter</kbd>.

EAS then uploads the project (about 1 MB) and builds it on Expo's servers. That usually takes 10 to 30 minutes, depending on the queue; the build itself takes only a few minutes. You can follow it on <https://expo.dev> → your project → **Builds**. When it finishes, the CLI prints an **install link and a QR code**.

Later builds reuse the stored certificate and profile and don't need the Apple login, unless you add a device.

---

## 6. Install on the iPhone

1. On the **registered iPhone**, open the install link from the build (or scan its QR code with the Camera app), and tap **Install**. The same link is on the build's page at expo.dev.
2. **Turn on Developer Mode.** iOS 16 and later only open internally distributed apps with Developer Mode on: **Settings → Privacy & Security → Developer Mode → On**. The iPhone restarts; confirm **Turn On** afterwards. The Developer Mode option only appears after the first internal build has been installed (or an install was attempted).
3. Open **AntiReel**. The first launch shows a short notice explaining that filtering applies only inside the app.

---

## 7. Rebuild and update

- **Updates over the air** (if you ran `npx eas update:configure` before building): a change to the app's JavaScript (the blocker, the toolbar, texts) reaches the installed app without a new build. Inside `mobile-app/`, run `npx eas update --channel preview --message "what changed"`. The app downloads it the next time it starts and uses it from the start after that (close it completely, then open it again). An update reaches only builds with the same runtime version, which `app.json` sets per platform (`ios.runtimeVersion`); see [Updates](development.md#updates-over-the-air).
- **New version of AntiReel:** run `git pull` in the repository and `npm install` in `mobile-app/`, then run the build command from step 5 again. Needed for changes to `app.json`, native modules or the Expo SDK; raise `expo.version` and `ios.runtimeVersion` for those, so over-the-air updates for the old build don't reach the new one. Install it from the new link; it replaces the installed app. Optionally raise `expo.ios.buildNumber` (or `expo.version`) in `app.json` first so you can tell builds apart. `eas.json` uses `appVersionSource: "local"`, so these values come from `app.json`.
- **Another iPhone:** run `npx eas device:create` for it, then build again. EAS asks whether to add the new device to the provisioning profile. Every device change needs a new build.
- **Expired signing:** Apple distribution certificates and ad hoc profiles expire after about a year, and the installed app stops opening when they do. Build again; EAS offers to create new credentials.

---

## Using the app

- **Sign in** with your Instagram username and password. Instagram may send a code by email or ask for a security check, as it does in any new browser. "Continue with Facebook" doesn't work: it needs facebook.com, which the app never opens.
- **What you see:** stories, your feed, posts, profiles, Explore search and messages, as on instagram.com. The feed opens on **Following** (the accounts you follow, newest first); the arrow at its top leads to For you, which shows no suggested posts from accounts you don't follow. Videos in the feed don't start on their own: each shows a still frame. Tapping a reel (in the feed, on a post, in a profile's grid) opens only that reel, full screen in Instagram's own player, with sound, like, comment, share and its menu; there is no next reel to swipe to. A reel someone sent you in a chat opens the same way, with reply. Once you turn the sound on for one video, or press a volume button, the videos after it play with sound too, until you mute one. Back from a reel returns to the top of your feed. There is no Reels tab in the bottom bar, no Reels tab on profiles, and Explore shows its search box without the suggestions grid.
- **Toolbar:** Back, Forward, Reload (shows a spinner while a page loads), Home and **More**, which has *Open Instagram link…* and *About Reels blocking*. A thin progress line at the top shows page loading. Swiping from the screen edge also goes back and forward.
- **Open Instagram link…:** paste a link someone sent you. A Reels link opens as that single reel. A link to another site gets the external-link prompt instead of opening.
- **Links to other websites** (including Instagram's `l.instagram.com` link redirects) never open automatically. You get a prompt naming the real site, with **Stay here** or **Open in Safari**. Links that would launch other apps, for example `instagram://`, which opens the official Instagram app, are blocked with a short message.
- **Uploads:** posting or sending a photo or video works through Instagram's own picker. The first time you choose **Take Photo or Video** (or the photo library), iOS asks for permission; you can change that later in *Settings → AntiReel*.
- **Errors:** if a page fails to load, a panel says so, with the reason, **Try again** and **Instagram home**. An HTTP error from Instagram shows a banner. If iOS ends the web process, a panel offers to reload. A page is never shown as loaded unless it loaded.
- **No notifications:** a built-in browser gets no push notifications. Open the app to see new messages and activity.

The app has no background modes and no permissions beyond the three upload ones above (each asked only when first used). It denies live camera and microphone requests from web pages, keeps App Transport Security strict, and runs its bundled blocker only on Instagram pages. More detail: [development.md](development.md#app-internals-iphone-and-android).

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| *Cannot find 'expo-modules-autolinking'* or *The module 'expo' is not installed*, and new `app.json`/`eas.json` files appear at the repository root | You ran `npx eas` from the repository root. Delete those two root files, `cd mobile-app`, and run the command again. |
| *Failed to register bundle identifier*, together with **"Apple Developer Program License Agreement Updated"** | Apple has a new agreement waiting. The team's **Account Holder** must sign in at <https://developer.apple.com/account> and accept it (also check App Store Connect → **Business** for pending agreements), then run the build again. EAS cannot accept it for you. |
| *Failed to register bundle identifier* without an agreement message, or the ID is reported as unavailable | Another Apple team already uses that bundle ID. Choose a different `expo.ios.bundleIdentifier` in `app.json` and build again. |
| A permissions error, or an error about an unknown project, right at the start | `app.json` still points at another account's EAS project. Do [step 3](#3-make-the-project-yours). |
| *Credentials are not set up* / `MissingCredentialsNonInteractiveError` | The first build can't run with `--non-interactive`; EAS needs your Apple login once. Run the build command without that flag. |
| *Unable to install "AntiReel"* / *integrity could not be verified* | This iPhone is not in the build's provisioning profile. Register it ([step 4](#4-register-your-iphone)) and build again. |
| The app is installed but won't open | Turn on Developer Mode ([step 6](#6-install-on-the-iphone)). If it opened before and stopped after about a year, the signing expired: build again. |
| No Developer Mode option in Settings | It appears only after the first internal build has been installed or an install was attempted. Install the build first, then look again. |
| Instagram asks for a code, a captcha or another security check when you sign in | Expected on a new sign-in in any browser. Complete it in the app; AntiReel doesn't change or skip it. |
| "Continue with Facebook" shows a *Leave AntiReel?* prompt | The app never opens facebook.com. Sign in with your Instagram username and password instead. |
| The Reels tab, a profile's Reels tab or the Explore grid shows again | Instagram changed its page. Update to the latest version; if it persists, open an issue with a screenshot. The Reels feed itself stays blocked (its addresses are redirected). |
| The project doesn't open in the Expo Go app | Expo Go has not been tried with this project and is not the supported path. Use the preview build from this guide. |

---

## Without a paid Apple membership (Mac only, not tested)

If you have a Mac with Xcode, you can sign with a free Apple ID's personal team instead of using EAS:

```bash
cd mobile-app
npx expo run:ios --device
```

This generates the native `ios/` project and builds it with Xcode on your Mac. You still need your own bundle ID ([step 3](#3-make-the-project-yours); you can skip `eas init`). Apps signed by a free personal team expire after 7 days and must be reinstalled from the Mac. This path has **not been tested** for AntiReel.
