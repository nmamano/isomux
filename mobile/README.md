# The phone apps

One Capacitor project for iPhone and Android. The plan and its reasons:
[internal-docs/mobile-apps.md](../internal-docs/mobile-apps.md).

- `web/`: the app's own page, the first screen. `bun build.ts` puts it in
  `dist/`, and `bun run cap sync` copies that into the native projects. The
  strings are the `mobile.*` keys of `shared/i18n`.
- `ios/`, `android/`: the native projects. Capacitor made them; we keep them in
  git and change them by hand. `OfficeView` is our plugin: it opens an office in
  a second web view, which has no Capacitor bridge and stays on the office's
  address.
- `android/app/src/release/` and `src/debug/`: Google's part of the
  notifications is only in the first. The test build has a stand-in
  (`PhoneAddress`, `TestPush`), so no test run is a phone at Google.
- `ios/App/ShareExtension/`: Isomux in the share sheet of other apps. It puts what
  the person shares into the app group's folder (`ios/App/Share/`), and the app
  gives it to the office's page.
- `ios/App/NewsExtension/`: the part of the app that Apple starts for a
  notification. It asks the offices what is new. `ios/App/News/` is the code that
  it shares with the app. Our server that wakes the phone is
  [wake-server/](../wake-server/README.md), and `WakeAddress.swift` has the public
  half of its key.
- A build for a real iPhone needs the app group at Apple for the app and both
  extensions, and push notifications for the app.
- `test/office.ts`: a scratch office for the phone tests. Its first lines say
  how a test gets a sign-in code or link.
- `test/`, `ios-ui-test/`: the phone tests. They run on GitHub's emulator and
  simulator (`.github/workflows/mobile.yml`), on a push to a `mobile/*` branch
  or by hand, because they need Xcode and the Android SDK.

`test/build-app.sh ios` (or `android`) makes a native project from a clean
checkout. It makes the test build, which also opens `http://` offices; the app
of the stores takes only `https://`.
