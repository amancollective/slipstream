# slipstream-capacitor

The Capacitor plugin for [Slipstream](https://github.com/amancollective/slipstream), live updates for your app's web code. It checks your Slipstream server for a new version, downloads it in the background, checks its checksum and signature, and loads it on the next launch. If a new version doesn't call `Slipstream.ready()` in time, it goes back to the last version that worked.

See the main [README](../README.md#add-the-plugin-to-your-app) for setup. Released under the [MIT licence](LICENSE).

- `src/core.js`: what happens on the phone, in JavaScript.
- `ios/Sources/SlipstreamPlugin/SlipstreamPlugin.swift` and `android/src/main/java/com/amandudeja/slipstream/SlipstreamPlugin.java`: which folder Capacitor serves, and rolling back.
- `src/sign.js` and `src/zip.js` are copies from the main `src/` folder, kept in step by `npm run build` there.
