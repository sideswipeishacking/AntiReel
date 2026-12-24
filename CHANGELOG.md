# Changelog

Versions are those of the phone app. The browser extension is still 1.0.0. Most changes to the app's blocker reach installed copies [over the air](docs/development.md#updates-over-the-air), without a new build.

## 1.1.0 (2026-12-19)

App only; the browser extension behaves as before.

**Added**

- **Full-screen reels.** A tapped reel opens in Instagram's own full-screen player, with sound, like, comment and share, and is locked to that one reel: swiping does nothing.
- **Sound that stays on.** Turn the sound on for one video and the videos after it play with sound, until you mute one.
- **Calmer home feed.** It opens on Following, hides suggested posts from accounts you don't follow, and starts no video on its own.
- **Volume buttons turn the sound on.** iPhone for now: this part needs a new build, and the Android one isn't built yet.

**Changed**

- Each platform has its own update runtime (iPhone 1.1.0, Android 1.0.0), so one `eas update` reaches both. Everything above except the volume buttons also reached Android 1.0.0 this way.

## 1.0.0 (2026-12-18)

First version: a Manifest V3 extension for Brave and Chrome, and an app for iPhone and Android.

- The Reels feed is blocked, its menu entry and the profile Reels tabs are hidden, and Explore keeps its search without the grid of suggestions.
- Stories, posts, profiles and messages work as usual. A reel opens on its own, with no next reel.
- Over-the-air updates for the app.

**Fixed while testing the first builds**

- An empty slot where the Reels button was in the logged-out bottom bar.
- *Try again* loading nothing after a failed load on Android.
- Reels sent in a chat: missing buttons, scrolling on to more reels, and a black stripe over the right side.
