# Contributing to Slipstream

Thanks for helping. Slipstream is for teams shipping Capacitor apps. Changes that keep updates safe (signed, checked, and easy to roll back) are the easiest to accept. If you've tried the plugin on a real phone, a note on what worked and what didn't is very welcome.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: the server and the command line use only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # the server, command line and plugin, with pretend phones
npm run build   # after changing src/, copy it into the plugin and the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: what phones call, what the command line calls, and the dashboard. |
| `cli/slipstream.mjs` | The slipstream command: keys, deploy, release, rollout, rollback and status. |
| `plugin/` | The Capacitor plugin your app installs: JavaScript in src/, and the native parts in ios/ and android/. |
| `plugin/src/core.js` | What the plugin does on the phone: check, download, verify, unpack, and report. |
| `src/store.js` | Apps, channels, versions, rollouts, rollbacks and device counts. |
| `src/api.js` | The JSON APIs, shared by the server and the demo. |
| `src/sign.js` | Signing and checking bundles with ECDSA P-256. |
| `src/zip.js` | Reading and writing zip files. |
| `src/sim.js` | A pretend phone, for the tests and the demo. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **Signed or nothing.** The server keeps only bundles signed with the app's key, and the phone checks again.
- **Easy to undo.** Every release can be rolled back, by you or by the phones.
- **Web code only.** Slipstream never changes native code, which stays with the app stores.
- **No dependencies.** The server and command line use only Node; the plugin needs only Capacitor and its Filesystem plugin.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
