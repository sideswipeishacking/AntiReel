# Android app: install it, or build it yourself

The Android app is the same Expo project as the iPhone app ([`mobile-app/`](../mobile-app)): an Instagram browser without the Reels feed. Stories, your feed (its reels play inline), posts, profiles and messages work, a tapped reel opens on its own, and the Reels tab is gone. You build your own copy in Expo's cloud (option 2); a ready-made APK (option 1) is not published yet.

> [!IMPORTANT]
> The app filters Instagram **only inside its own built-in browser**. The official Instagram app, Chrome and other browsers keep showing the Reels feed; Android gives apps no way to change them. Use AntiReel instead of the Instagram app, and uninstall the Instagram app (or at least disable it).

**Contents:** [Option 1: Download the APK](#option-1-download-the-apk) · [Option 2: Build it yourself with EAS](#option-2-build-it-yourself-with-eas) · [Option 3: Build locally with Android Studio](#option-3-build-locally-with-android-studio-not-tested) · [Try it in the Android Studio emulator](#try-it-in-the-android-studio-emulator) · [Using the app](#using-the-app) · [Permissions and privacy](#permissions-and-privacy) · [Troubleshooting](#troubleshooting)

---

## Option 1: Download the APK

> [!NOTE]
> **No release is published yet**, so the links below don't work for now. Use [option 2](#option-2-build-it-yourself-with-eas). This section describes how it works once an APK is on the Releases page.

**Direct download:** <https://github.com/sideswipeishacking/AntiReel/releases/latest/download/AntiReel-android.apk>
(all versions: [Releases](https://github.com/sideswipeishacking/AntiReel/releases))

The APK is built by EAS Build from this repository and signed with the project's own key. It runs on **Android 7.0 or newer**, is about **68 MB** (one APK for all phone processors), and each release lists its SHA-256 checksum and signing-certificate fingerprint.

1. **On your Android phone**, open the direct download link above (or the Releases page) and download **`AntiReel-android.apk`**.
2. Open the downloaded file, from the browser's download notification or from **Files → Downloads**.
3. Android asks whether that app (your browser or Files) may install unknown apps. Tap **Settings**, turn on **Allow from this source**, go back and tap **Install**.
4. Google Play Protect may warn about an app it hasn't seen before, because AntiReel is not from the Play Store. The wording varies by phone (for example *More details → Install anyway*). Only continue for an APK you downloaded from this repository's Releases page.
5. Open **AntiReel**. The first launch shows a short notice explaining that filtering applies only inside the app.

**Check the download (optional).** Each release lists the APK's SHA-256 checksum. Compare it with yours:

- Windows: `certutil -hashfile AntiReel-android.apk SHA256`
- macOS / Linux: `shasum -a 256 AntiReel-android.apk`

**Updates over the air:** fixes to the blocker and the app's screens arrive without a new APK. The app checks for one each time it starts, downloads it in the background and uses it from the next start (close AntiReel completely, then open it again). A new APK is only needed when a release says so (new app version).

**Update to a new APK:** download the newer APK from Releases and install it over the old one. Your app data (for example your Instagram sign-in) is kept, because every release is signed with the same key.

**Uninstall:** long-press the AntiReel icon → **Uninstall** (or *Settings → Apps → AntiReel → Uninstall*).

---

## Option 2: Build it yourself with EAS

Builds a signed APK in Expo's cloud. **No Android Studio, no Mac and no Google Play account needed.**

### What you need

| | Notes |
|---|---|
| **Expo account** | Free: <https://expo.dev/signup>. The free plan includes a limited number of cloud builds per month. |
| **Computer** | Windows, macOS or Linux with **Node.js 20 or newer** (current LTS recommended), npm and **git**. |
| **EAS CLI** | `npm install -g eas-cli` (tested with 28.4.0). All commands below are `npx eas …`. |

### Steps

**Run every `npx eas` command inside `mobile-app/`.** From the repository root, EAS finds the wrong `package.json`, writes stray `app.json`/`eas.json` files there and fails with *Cannot find 'expo-modules-autolinking'*.

1. **Get the code and install dependencies:**

   ```bash
   git clone https://github.com/sideswipeishacking/AntiReel.git
   cd AntiReel/mobile-app
   npm install
   ```

2. **Make the project yours.** `mobile-app/app.json` points at the maintainer's Expo project. You can't build into someone else's project, so edit `mobile-app/app.json`:

   | Field | Change |
   |---|---|
   | `expo.owner` | **Delete** this line. |
   | `expo.extra` | **Delete** the whole `"extra": { … }` block. `eas init` adds your own project ID. |
   | `expo.updates` | **Delete** the whole `"updates": { … }` block: it points at the maintainer's update server. To publish updates of your own, run `npx eas update:configure` after `eas init` (step 3). |
   | `expo.android.package` | Your own ID, for example **`com.yourname.antireel`**. Letters, digits and underscores; every part starts with a letter. |
   | `expo.ios.bundleIdentifier` | The same ID, if you also build for iPhone ([build-ios.md](build-ios.md)). |

3. **Log in and create your EAS project:**

   ```bash
   npx eas login
   ```

   ```bash
   npx eas init
   ```

4. **Build:**

   ```bash
   npx eas build --platform android --profile preview
   ```

   The `preview` profile in `eas.json` makes an **APK** (`"buildType": "apk"`) that installs directly on any phone. The first build asks **"Generate a new Android Keystore?"**: answer **Y**. EAS creates the signing key and stores it with your project; every later build reuses it, which lets new versions install over old ones. (With `--non-interactive`, EAS generates the key without asking.)

   The upload is under 1 MB. The build runs on Expo's servers and usually takes 10 to 20 minutes, depending on the queue. When it finishes, the CLI prints a **link and a QR code** for the APK; the build is also listed at <https://expo.dev> → your project → **Builds**.

5. **Install:** open the link (or scan the QR code) on your phone, download the APK and install it as in [Option 1](#option-1-download-the-apk), steps 2 to 5. From a computer you can also use `adb install` ([below](#try-it-in-the-android-studio-emulator)).

**Keep your key.** If you publish your own builds, keep a backup of the keystore: `npx eas credentials -p android` (inside `mobile-app/`) shows it and offers to download it. Without that key, future versions can't be installed over existing ones.

**Updates over the air** (only if you ran `npx eas update:configure`): a change to the app's JavaScript (the blocker, the toolbar, texts) can reach installed copies without a new build. Inside `mobile-app/`, run `npx eas update --channel preview --message "what changed"`. An update reaches only builds with the same runtime version, which `app.json` sets per platform (`android.runtimeVersion`, 1.0.0 for the released APK); see [Updates](development.md#updates-over-the-air).

**New version:** for changes to `app.json`, native modules or the Expo SDK, run `git pull` and `npm install`, raise `expo.version` and `expo.android.versionCode` in `app.json` (and `expo.android.runtimeVersion` if the new JavaScript can't run on the old build; see [Updates](development.md#updates-over-the-air)), and build again. `eas.json` uses `appVersionSource: "local"`, so these numbers come from `app.json`.

---

## Option 3: Build locally with Android Studio (not tested)

If you'd rather not use Expo's cloud, Expo can build on your own computer with the Android SDK that Android Studio installs:

```bash
cd mobile-app
npm install
npx expo run:android --variant release
```

This generates the native `android/` folder (git-ignored), builds with Gradle and installs the app on a connected phone or a running emulator. It needs Android Studio's SDK and JDK, several GB of disk space for Gradle's downloads, and a set `ANDROID_HOME`. Expo's template signs such local release builds with a debug key, which is fine for your own phone but not for sharing. This path has **not been tested** for AntiReel; the tested path is Option 2.

---

## Try it in the Android Studio emulator

1. In Android Studio, open **Device Manager** and start a virtual device. A recent system image (API 35 or newer, *Google APIs* or *Google Play*) works. Give it at least **2 GB of free internal storage**: an emulator whose storage is full refuses installs with `INSTALL_FAILED_INSUFFICIENT_STORAGE`.
2. Install the APK, either by **dragging the APK file onto the emulator window**, or with adb:

   ```bash
   adb install AntiReel-android.apk
   ```

   `adb` is in `platform-tools` of the Android SDK (on Windows: `%LOCALAPPDATA%\Android\Sdk\platform-tools`).
3. Open **AntiReel** from the emulator's app drawer.

The release APK was tested this way on an emulated Pixel 9 Pro with Android 17 (API 37), signed out. Signed-in use (feed, stories, chats, uploads) has not been tested on Android yet. Details are in [development.md](development.md#android-emulator-testing).

---

## Using the app

- **Sign in** with your Instagram username and password. Instagram may send a code by email or ask for a security check, as it does in any new browser. "Continue with Facebook" doesn't work: it needs facebook.com, which the app never opens.
- **What you see:** stories, your feed, posts, profiles, Explore search and messages, as on instagram.com. The feed opens on **Following** (the accounts you follow, newest first); the arrow at its top leads to For you, which shows no suggested posts from accounts you don't follow. Videos in the feed don't start on their own: each shows a still frame. Tapping a reel (in the feed, on a post, in a profile's grid) opens only that reel, full screen in Instagram's own player, with sound, like, comment, share and its menu; there is no next reel to scroll to. A reel someone sent you in a chat opens the same way, with reply. Once you turn the sound on for one video, the videos after it play with sound too, until you mute one (the volume buttons do this too from the next Android build). Back from a reel returns to the top of your feed. There is no Reels tab in the bottom bar, no Reels tab on profiles, and Explore shows its search box without the suggestions grid.
- **Toolbar:** Back, Forward, Reload (shows a spinner while a page loads), Home and **More**, which has *About* and *Open Instagram link…*. A thin progress line at the top shows page loading.
- **Android Back button or gesture:** goes back in the page history. On the first page it leaves the app as usual.
- **Open Instagram link…:** paste a link someone sent you. A Reels link opens as that single reel. A link to another site gets the external-link prompt instead of opening.
- **Links to other websites** (including Instagram's `l.instagram.com` link redirects) never open automatically. You get a prompt naming the real site, with **Stay here** or **Open in browser** (your default browser, where Reels are not blocked).
- **Links that would open other apps** (for example the Instagram app's `intent://` and `instagram://` links) are blocked with a short message.
- **Uploads:** posting or sending a photo or video goes through Android's own picker (gallery and files; some phones also offer the camera app there). AntiReel itself has no camera, microphone or storage permission: a photo you take in the picker is taken by the camera app and handed over. Not tested on Android yet; please open an issue if the picker doesn't open.
- **Errors:** if a page fails to load (for example offline), a panel says so, with the reason, **Try again** and **Instagram home**. If Android ends the page's process, a panel offers to reload it. A page is never shown as loaded unless it loaded.
- **No notifications:** a built-in browser gets no push notifications. Open the app to see new messages and activity.

---

## Permissions and privacy

- The app requests **no runtime permissions**: no camera, microphone, location, storage, contacts or notifications. Uploads go through Android's own picker, which needs none of them. Its manifest asks only for **full network access** (`INTERNET`) and **view network connections** (`ACCESS_NETWORK_STATE`, which the update module uses to see whether the phone is online), plus an internal permission the Android libraries declare for the app itself. Neither is a runtime permission: Android doesn't ask about them. (On Android 17, the system also lists *local network access* for apps built for earlier Android versions; AntiReel's manifest doesn't request it.)
- Camera, microphone, location, storage, overlay and vibration permissions are explicitly removed from the app's manifest (`android.blockedPermissions` in `app.json`). If a web page asks for camera or microphone, the request is refused.
- **Cleartext HTTP is off**, and HTTPS pages may not load HTTP content (`mixedContentMode="never"`).
- **Backups are off** (`allowBackup: false`), so the app's data, including your Instagram sign-in, isn't copied into device backups.
- The app collects and sends nothing itself. The only thing it stores is whether you have dismissed the first-run notice. The app's code, the blocker included, is bundled in the app. At each launch the app asks Expo's update server (`u.expo.dev`) whether there is a newer version of that code for its app version; the request carries the platform, the app version, the update channel and a random ID per install, which Expo uses to count installs. A downloaded update takes effect the next time the app starts.

---

## Troubleshooting

| Problem | What to do |
|---|---|
| *App not installed*, or *package conflicts with an existing package* | An AntiReel signed with a different key is already installed (for example your own build and the release APK). Uninstall the existing one first. |
| *For your security, your phone is not allowed to install unknown apps from this source* | Allow installing unknown apps for the app you're installing from (step 3 of [Option 1](#option-1-download-the-apk)). |
| *There was a problem parsing the package* | The download is incomplete (download it again), or the phone's Android version is older than the app supports. |
| `INSTALL_FAILED_INSUFFICIENT_STORAGE` on an emulator | The emulator's internal storage is full. Free space on it, or edit the device in Device Manager and give it more internal storage. |
| Errors about `expo-modules-autolinking`, or `app.json`/`eas.json` appear at the repository root | You ran `npx eas` from the repository root. Delete those two files, `cd mobile-app`, and run it again. |
| A permissions error, or an unknown project, right at the start of `eas build` | `app.json` still points at another account's EAS project. Do step 2 of [Option 2](#option-2-build-it-yourself-with-eas). |
| Instagram asks for a code, a captcha or another security check when you sign in | Expected on a new sign-in in any browser. Complete it in the app; AntiReel doesn't change or skip it. |
| "Continue with Facebook" shows a *Leave AntiReel?* prompt | The app never opens facebook.com. Sign in with your Instagram username and password instead. |
| The Reels tab, a profile's Reels tab or the Explore grid shows again | Instagram changed its page. Update to the latest release; if it persists, open an issue with a screenshot. The Reels feed itself stays blocked (its addresses are redirected). |
