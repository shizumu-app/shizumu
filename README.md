# shizumu

a private writing app where you write to think.

> write to think.
> pin what matters.
> trail what continues.

[website](https://shizumu.app) · [try it in your browser](https://shizumu.app/try/) · [download](https://shizumu.app/#download) · [google play](https://play.google.com/store/apps/details?id=app.shizumu.Shizumu) · [app store](https://apps.apple.com/app/id6814965150) · [flathub](https://flathub.org/apps/app.shizumu.Shizumu)

<a href="https://flathub.org/apps/app.shizumu.Shizumu"><img alt="download on flathub" height="40" src="https://shizumu.app/assets/badges/flathub.png"></a>
<a href="https://play.google.com/store/apps/details?id=app.shizumu.Shizumu"><img alt="get it on google play" height="58" src="https://shizumu.app/assets/badges/googleplay.png"></a>
<a href="https://apps.apple.com/app/id6814965150"><img alt="download on the app store" height="40" src="https://shizumu.app/assets/badges/appstore.svg"></a>

[![As seen on Open Source Alternatives](https://www.opensourcealternatives.to/badge-osa.svg)](https://www.opensourcealternatives.to)

## quick start

```bash
npm install
npm run dev             # web version at http://localhost:1420
```

## build

```bash
npm install
npm run build           # frontend → dist/
npx tauri build         # desktop app (Linux: flatpak is the shipped package; requires system libs)
```

### linux prerequisites (fedora)

```bash
sudo dnf install webkit2gtk4.1-devel libsoup3-devel javascriptcoregtk4.1-devel gtk3-devel
```

## how the app works

- writing is offline by default — no account needed, no data leaves your device.
- sync requires a relay server. the app ships pointing at the official relay
  (`relay.shizumu.app`) when sync is enabled. to run your own relay see
  [shizumu-relay](https://github.com/shizumu-app/shizumu-relay).
- to change the relay url: **settings → sync → relay url**.

## tech stack

- **desktop:** svelte 5 + tauri 2 (rust backend)
- **database:** sqlite via sqlx (local-first)
- **sync:** end-to-end encrypted, zero-knowledge relay

## license

apache-2.0. see [LICENSE](./LICENSE). the sync relay is a separate
repository and stays agpl-3.0-or-later: [shizumu-relay](https://github.com/shizumu-app/shizumu-relay).

## support

the app is free and stays free. sync through our relay costs money to run; if
you would rather it kept running, [support it on ko-fi](https://ko-fi.com/shizumu).
supporting buys nothing.
