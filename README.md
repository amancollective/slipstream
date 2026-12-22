<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/slipstream-logo.svg">
    <img src="assets/brand/slipstream-logo-on-light.svg" alt="Slipstream" width="320">
  </picture>
</p>

<p align="center"><b>Fix it today, not after app review.</b><br>Slipstream sends updates to your Capacitor app's web code straight to phones, without a store release. Deploy after your build, and phones load the new version on their next launch: signed, on the channel you choose, to as many phones as you choose, and rolled back by itself if it doesn't start. You host the server.</p>

<p align="center">
  <a href="https://amancollective.github.io/slipstream/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#add-the-plugin-to-your-app">Add the plugin</a> ·
  <a href="#deploy">Deploy</a>
</p>

![Slipstream's dashboard for an app called Fernway: production on version 2.4.1 for 25 percent of phones with everyone else on 2.4.0, beta on 2.5.0-rc.2, and version 2.4.2 marked failed after phones rolled it back by themselves, next to the slipstream deploy command.](docs/example.png)

## What it does

Most of a Capacitor app is web code. When a one-line bug fix has to wait for app review, users keep hitting the bug for days. With Slipstream:

1. **Add the plugin** to your app, with your server's address and your public key.
2. **Deploy after your build**: `slipstream deploy` zips your web folder, signs it, and uploads it, from your computer or CI.
3. **Phones get it on next launch.** The plugin checks for updates, downloads in the background, checks the signature, and switches the next time the app opens. Phones that are offline catch up later.

Also:

- **Signed bundles.** You sign each bundle with a private key that never leaves your computer or CI. The server keeps only bundles that match your public key, and each phone checks again with the key built into the app. Even someone who breaks into your server can't send your users code you didn't sign.
- **Automatic rollback.** A new version has to call `Slipstream.ready()` within 10 seconds of starting. If it doesn't (a blank screen, a crash at start), the phone goes back to the last version that worked. When 5 phones and at least a fifth of those that tried a version roll it back, Slipstream stops sending it and puts the channel back on the version before.
- **Channels.** `production`, `staging` and `beta`, each on its own version. Pick a channel in capacitor.config, for example a separate build for testers.
- **Gradual rollouts.** Release to 5% of phones, then widen. Phones outside the rollout stay on the channel's last full release. The same phone is always in or out, so nobody flips back and forth.
- **Native version checks.** If a bundle needs a newer app from the store (because it uses a new native plugin), deploy it with `--min-native 1.5.0`. Older apps don't get it.
- **Stats per version.** Phones active in the last 30 days on each version, and how many applied it or rolled it back.

[Try the demo](https://amancollective.github.io/slipstream/app/). It runs the real server code in your browser, with 300 pretend phones. Deploy a fix to 25% of them, then deploy a broken version and watch the phones roll it back.

**What it doesn't do.** Slipstream only updates web code: HTML, JavaScript, CSS and other files in your web folder. Native code, native plugins and app settings still ship through the App Store and Google Play. Updates apply on the next launch, not while someone is using the app. There's one set of channels per app, not per user or country.

**Is this allowed?** Apple's developer agreement lets apps download interpreted code, such as JavaScript run by WebKit, as long as it doesn't change the app's main purpose, create a store for other code, or get around the system's security. Google Play's rules on apps updating themselves don't apply to JavaScript running in a WebView. Use Slipstream for fixes and improvements, not to turn your app into a different one, and check the current rules for your app.

**Tested how.** The server, the command line and the plugin's JavaScript are tested together in [test/](test/), with a pretend phone ([src/sim.js](src/sim.js)) that behaves like the plugin's native code. The native parts (Swift and Java, about 150 lines each) follow how Capacitor serves downloaded files, but **they haven't been run on real phones yet**. Try it on a test build first, and please [open an issue](https://github.com/amancollective/slipstream/issues) with what you find.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer for the server and the command line. Neither has other dependencies.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/slipstream.git
cd slipstream
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `SLIPSTREAM_PUBLIC_URL` to the address Render gives you (or your own domain). Bundles are kept on a disk, which needs one of Render's paid plans. Sign in with the `SLIPSTREAM_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t slipstream .
docker run -d -p 8080:8080 -v slipstream-data:/data \
  -e SLIPSTREAM_PASSWORD='choose-a-long-password' \
  -e SLIPSTREAM_PUBLIC_URL='https://updates.yourcompany.com' \
  slipstream
```

Phones download from this server, so put it on `https` behind your usual proxy (set `SLIPSTREAM_TRUST_PROXY=1` if the proxy is on another machine), or in front of a CDN.

## Add the plugin to your app

**1. Make your signing keys** on your computer:

```bash
npx github:amancollective/slipstream keys
```

This saves `slipstream-private.pem` (keep it out of git, and store it as a secret in CI) and prints the public key. In the dashboard, choose **Add an app**, paste the public key, and copy the deploy token it shows you once.

**2. Install the plugin.** It's in the [plugin](plugin/) folder of this repository. Copy that folder into your project as `slipstream-plugin`, then:

```bash
npm install ./slipstream-plugin @capacitor/filesystem
npx cap sync
```

It works with Capacitor 6 and 7, on iOS 14 and Android 6 or newer.

**3. Configure it** in `capacitor.config.ts`:

```ts
plugins: {
  Slipstream: {
    server: 'https://updates.yourcompany.com',
    app: 'your-app-id',
    channel: 'production',        // or staging, or beta
    publicKey: 'MFkwEwYHKoZIzj0CAQ…',
    readyTimeout: 10000,          // how long a new version has to call ready()
  },
},
```

**4. Call it** from your app's start-up code:

```ts
import { App } from '@capacitor/app';
import { Slipstream } from 'slipstream-capacitor';

// Once your app has rendered its first screen. A new version that never gets here is rolled back.
Slipstream.ready();

// Check for updates now, and whenever the app comes back to the front.
Slipstream.sync();
App.addListener('resume', () => Slipstream.sync());
```

`sync()` resolves to `{ status: 'downloaded', version: '2.4.1' }` when a new version will load on the next launch, `'up-to-date'` when there's nothing new, or `'pending'` when one is already waiting. In a browser (not a native app), every call does nothing.

## Deploy

After each build, from your computer or CI:

```bash
npm run build
export SLIPSTREAM_SERVER=https://updates.yourcompany.com SLIPSTREAM_APP=your-app-id SLIPSTREAM_TOKEN=sst_…
npx github:amancollective/slipstream deploy --key slipstream-private.pem --channel production --rollout 25
```

The version comes from your `package.json` unless you pass `--version`. Without `--channel`, the bundle is uploaded but not sent to anyone yet. Other commands:

| Command | What it does |
| --- | --- |
| `slipstream release 2.4.1 --channel beta` | Puts an uploaded version on a channel. |
| `slipstream rollout 50` | Widens or narrows the current rollout on production (or `--channel`). |
| `slipstream rollback` | Goes back to the channel's previous version, or to the files built into the app. |
| `slipstream status` | Each channel's version, and each version's phones and rollbacks. |

In CI, put the private key itself in `SLIPSTREAM_PRIVATE_KEY` (a secret) instead of `--key`. For GitHub Actions:

```yaml
- run: npm ci && npm run build
- run: npx github:amancollective/slipstream deploy --channel staging
  env:
    SLIPSTREAM_SERVER: https://updates.yourcompany.com
    SLIPSTREAM_APP: your-app-id
    SLIPSTREAM_TOKEN: ${{ secrets.SLIPSTREAM_TOKEN }}
    SLIPSTREAM_PRIVATE_KEY: ${{ secrets.SLIPSTREAM_PRIVATE_KEY }}
```

You can also put `server` and `app` in a `slipstream.json` file next to your `package.json`.

## Settings

| Setting | What it does |
| --- | --- |
| `SLIPSTREAM_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Slipstream runs on. |
| `SLIPSTREAM_PUBLIC_URL` | The `https` address phones reach this server at, for download links. |
| `SLIPSTREAM_SECRET` | Optional. Signs your dashboard sign-in and device fingerprints. Set a long random value so they survive restarts. |
| `SLIPSTREAM_DEVICE_LIMIT` | Check-ins a minute from one network address. Default 600. |
| `SLIPSTREAM_DATA_DIR` | Where everything is kept. Default `./data`. |
| `SLIPSTREAM_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

**What's kept.** In the data folder: `slipstream.json` (apps, channels, versions and their stats, and only fingerprints of deploy tokens) and the bundles under `bundles/`. Each phone makes a random id the first time it runs; the server keeps a keyed fingerprint of it with the version, channel, app version, platform and when it last checked in, so it can count phones per version. Nothing about the person is sent. Phones not seen for 90 days are forgotten when there are many.

## Making changes

```bash
npm test        # the server, command line and plugin together, with pretend phones
npm run build   # copy src/ into the plugin and the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md). If you've tried the plugin on a real phone, an issue saying what worked is very welcome.

## Want help?

Slipstream is made by **Aman Dudeja**. If you'd like it set up for your app, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

The server and command line are released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence. The [plugin](plugin/) that goes into your app is under the [MIT licence](plugin/LICENSE), so it puts nothing on your app's own licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's app and phones are made up. Capacitor, the App Store and Google Play belong to their owners, and Slipstream isn't connected with them. The Slipstream name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
