<p align="center">
  <img src="docs/images/banner.png" alt="AntiReel: all of Instagram, none of the endless Reels. Free and open source, for iPhone, Android, Brave and Chrome." width="100%">
</p>

<p align="center">
  <a href="https://github.com/sideswipeishacking/AntiReel/releases/latest/download/AntiReel-android.apk"><img src="https://img.shields.io/badge/Download_for_Android-5a1f96?style=for-the-badge&logo=android&logoColor=white" alt="Download for Android"></a>
  <a href="#brave-and-chrome"><img src="https://img.shields.io/badge/Add_to_Brave_or_Chrome-5a1f96?style=for-the-badge&logo=brave&logoColor=white" alt="Add to Brave or Chrome"></a>
  <a href="#iphone"><img src="https://img.shields.io/badge/Build_for_iPhone-5a1f96?style=for-the-badge&logo=apple&logoColor=white" alt="Build for iPhone"></a>
</p>

You open Instagram to answer a message. Forty minutes later you're still swiping.

AntiReel takes out the part that does that, the endless Reels feed, and leaves you the rest: your friends' posts, stories, messages, profiles and search. You can still watch a reel somebody sends you. There just isn't a next one.

## See the difference

<p align="center">
  <img src="docs/images/explore-before-after.png" alt="Instagram's Explore page on two phones. Without AntiReel: a wall of suggested reels and a Reels button in the bottom bar. With AntiReel: only the search box, and no Reels button." width="820">
</p>

This is the same Explore page. The wall of suggestions is gone, search still works, and the Reels button has left the bottom bar.

## What you get in the app

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/images/app-feed.png" alt="The home feed in AntiReel, open on Following, with stories at the top and a video waiting to be tapped" width="300"></td>
    <td width="50%" align="center"><img src="docs/images/app-reel.png" alt="A single reel open full screen in AntiReel, with like, comment and share buttons" width="300"></td>
  </tr>
  <tr>
    <td valign="top"><b>A feed of people you chose</b><br>Opens on Following, newest posts first. Suggested posts are hidden, and videos wait for your tap.</td>
    <td valign="top"><b>One reel, full screen</b><br>Like it, comment, share it. Swipe up and nothing happens: it's locked to that reel.</td>
  </tr>
</table>

And the small things:

- 🔊 **Sound stays on.** Unmute one video and the next ones play with sound too. On iPhone, pressing a volume button does it.
- 💬 **Reels from friends still work.** Open one from a chat, watch it, reply. It won't lead to another.
- ⭕ **Stories are untouched.** They play exactly as they always did.
- 🔄 **Fixes arrive on their own.** The app picks up blocker updates when it starts, without a new install.

## On your computer

<p align="center">
  <img src="docs/images/extension.png" alt="Instagram in a desktop browser with the AntiReel extension: stories and posts are there, the Reels button in the side menu is gone" width="820">
</p>

The browser extension removes the Reels button, the Reels tab on profiles and the Explore grid. Clicking a reel opens only that reel, with its comments. There is nothing to set up and no button to press.

## What works where

| | iPhone app | Android app | Brave and Chrome |
|---|:---:|:---:|:---:|
| Endless Reels feed blocked | ✅ | ✅ | ✅ |
| Reels buttons and Explore grid hidden | ✅ | ✅ | ✅ |
| Stories, posts, messages, search | ✅ | ✅ | ✅ |
| Tapped reel opens on its own | ✅ full screen | ✅ full screen | ✅ with comments |
| Feed opens on Following, no suggested posts | ✅ | ✅ | – |
| Feed videos wait for your tap | ✅ | ✅ | – |
| Sound stays on | ✅ | ✅ | – |
| Volume buttons turn the sound on | ✅ | next version | – |

## Get AntiReel

### Android

1. Download **[AntiReel-android.apk](https://github.com/sideswipeishacking/AntiReel/releases/latest/download/AntiReel-android.apk)** on your phone (Android 7.0 or newer).
2. Open it, and allow the install when Android asks. It isn't from the Play Store, so you may see a warning.
3. Sign in to Instagram, then close the app fully and open it once more to get the latest version of the blocker.

Android is the newest part: it has only been tested signed out, on an emulator. [Tell me how it goes](https://github.com/sideswipeishacking/AntiReel/issues). More help: **[Android guide](docs/build-android.md)**.

### Brave and Chrome

1. **[Download AntiReel](https://github.com/sideswipeishacking/AntiReel/archive/refs/heads/main.zip)** and unzip it somewhere it can stay.
2. Open `brave://extensions` or `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `chrome-extension` folder.

More help: **[browser guide](docs/browser-extension.md)**.

### iPhone

Apple doesn't allow a simple download, so you build your own copy. You don't need a Mac, but you do need a paid Apple Developer membership and a free Expo account. The **[iPhone guide](docs/build-ios.md)** takes you through every step.

> [!IMPORTANT]
> The phone app only changes Instagram inside AntiReel. The official Instagram app keeps its Reels, so delete it or move it off your home screen.

## Your data stays yours

AntiReel has no analytics, no ads and no server of its own. You sign in on Instagram's own page, and AntiReel never likes, follows or posts anything for you. The phone app only asks Expo's update service whether there is a newer version.

Everything in detail, including known limits: **[privacy, limits and testing](docs/privacy-and-limits.md)**.

## Good to know

<details>
<summary><b>Do I get notifications?</b></summary>
<br>
No. AntiReel shows Instagram's website, which can't send push notifications inside an app.
</details>

<details>
<summary><b>Can I sign in with Facebook?</b></summary>
<br>
No. The app never opens facebook.com, so use your Instagram username and password.
</details>

<details>
<summary><b>Some suggested posts still show up. Why?</b></summary>
<br>
AntiReel recognises them by Instagram's English labels. Set Instagram to English, or stay on Following, which never has them.
</details>

<details>
<summary><b>Instagram changed and something slipped through. What now?</b></summary>
<br>
<a href="https://github.com/sideswipeishacking/AntiReel/issues">Open an issue</a>. Instagram redesigns its pages often, and the hiding sometimes has to catch up. The Reels feed itself is blocked by its address, so it stays blocked.
</details>

## Look inside, or help out

AntiReel is open source under the [MIT license](LICENSE). See [how it works](docs/development.md), [how to contribute](CONTRIBUTING.md) and [what's new](CHANGELOG.md).

<sub>Screenshots show real Instagram pages, with AntiReel's blocker running unless marked otherwise, in drawn phone and browser frames. People, photos and captions are replaced with samples. AntiReel is not affiliated with, endorsed by or sponsored by Instagram or Meta. Instagram and Reels are trademarks of Meta Platforms, Inc.</sub>
