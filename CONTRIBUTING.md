# Contributing

Bug reports and pull requests are welcome. Instagram changes its pages often, so reports of something that stopped being blocked, or that is wrongly hidden, help most.

## Report a problem

[Open an issue](https://github.com/sideswipeishacking/AntiReel/issues) and say:

- which part you use (extension, Android app or iPhone app) and its version;
- your browser or phone, with its version;
- the kind of page (home feed, Explore, a profile, a chat, a story) and your Instagram language;
- what you expected and what happened.

**Issues are public.** Remove usernames, messages and other people's posts from screenshots, and never post cookies or passwords.

## Make a change

You need Node.js 20 or newer.

```bash
git clone https://github.com/sideswipeishacking/AntiReel.git
cd AntiReel/mobile-app
npm install
cd ..
node test.js
```

- The blocker lives in `chrome-extension/`. The app uses a generated copy, so after changing `content.js`, `content.css` or `page-hook.js`, run `node scripts/build-app-blocker.js` and commit the result. Never edit `blockerScript.generated.ts` by hand.
- Don't select by Instagram's class names: they change with every release. Use link targets, roles and labels.
- The blocker makes no network requests and uses no `eval` or `innerHTML`. The tests enforce this.
- Add a test for the behaviour you change.

Before a pull request, run:

```bash
node test.js
node scripts/build-app-blocker.js --check
node scripts/chrome-smoke-test.js --brave
```

If you changed the app, also run `npx tsc --noEmit` inside `mobile-app/`.

[docs/development.md](docs/development.md) covers how Instagram's pages behave, how the blocker works and every test in detail.

By contributing, you agree that your work is published under the [MIT license](LICENSE).
