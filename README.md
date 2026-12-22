# Replay Viewer

Local Windows tray app that reads Fortnite demo files from your Demos folder and shows roster and timeline.

Releases: https://github.com/ddev01/fn-replay-viewer/releases

How it works, in detail: [docs/architecture.md](docs/architecture.md)

## Install

1. Download **ReplayViewer-Setup-*.exe** from [Releases](https://github.com/ddev01/fn-replay-viewer/releases).
2. Run the installer. It does not need Administrator rights.
3. If Windows SmartScreen appears, choose **More info** then **Run anyway**. This build is unsigned; signing it (for example with Microsoft's Azure Artifact Signing, formerly Trusted Signing — a subscription of about $10/month, no hardware token) would show a publisher name, but SmartScreen still warns until a reputation builds up.
4. Leave **Launch Replay Viewer** checked on the last page.

That copies the app to `%LocalAppData%\ReplayViewer` and adds a Start Menu shortcut. The installer also offers **Start Replay Viewer when I sign in**, which you can change later from the tray icon.

Uninstall from **Settings → Apps** (or Apps & features). App data such as logs is left in `%LocalAppData%\ReplayViewer`.

The zip on the release is only for the in-app updater. You do not need to unzip it yourself.

## Use

The page opens on loopback and shows your most recent finished replay by itself; reloading keeps you on the same one. The **☰** button beside the search box lists every replay in the Demos folder, plus matches that are still cached after Fortnite deleted the file. Each row shows its map (or **Creative**), date, play window, kills and placement, more rows page in as you scroll, and a replay that has been opened before comes back instantly. If a replay does not record which player you were, the You tab asks you to point at yourself once and remembers it — Creative replays are the ones that cannot name you. A replay the parser cannot read at all is listed as **Broken replay file** with a hover explanation, and is never retried. The list refreshes when you return to it. Right-click the tray icon for **Open**, **Check for updates**, **Start with Windows**, and **Exit**.

The chart button at the top right opens **Statistics**: who you play with and against most, who you eliminate and who eliminates you, and how your win rate changes by mode, map, squad size and time. It covers Battle Royale and Reload from the last 1000 saved games, leaves Creative out, follows the account switches in the sidebar, and is worked out in the page while it is open.

Updates are checked at launch and every six hours. A newer release is downloaded and verified in the background, and installs itself the next time Replay Viewer starts. The page shows a banner with an **Update now** button if you would rather restart straight away, and the tray menu offers the same thing. Nothing installs unless the download passes its detached signature check.

### Optional: streamer linking (owner only)

Off unless `%LocalAppData%\ReplayViewer\linking.json` exists, so nothing else changes and nothing is sent. With a file of the form `{"baseUrl": "https://<server>", "token": "<token>"}` the page marks replays whose F9 lookup found no streamer or only weak guesses, and each player gets a pencil to review and correct their Twitch or TikTok link. The token stays in the app: the page only talks to loopback. Read once at start, so restart the app after editing it. Besides the update check, this is the only network traffic.

## Build

Install [.NET SDK 10.0.401](https://dotnet.microsoft.com/download) (`global.json` pins it, and restore uses the committed `packages.lock.json` files), plus [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`choco install innosetup`) to build the installer. Node is only needed for the frontend checks: if `package.json` is present, run `npm ci` first.

`scripts/verify.ps1` runs every check CI runs — locked restore, build, tests, format check, and the frontend lint/typecheck/UI tests when `package.json` is present:

```powershell
pwsh -File scripts/verify.ps1
```

To build the release artifacts:

```powershell
pwsh -File scripts/pack.ps1
```

That writes:

- `artifacts/installer/ReplayViewer-Setup-<version>.exe`
- `artifacts/ReplayViewer-win-x64-<version>.zip`

Push a matching git tag (for example `v1.0.6`) to have GitHub Actions attach both files to the release.

NameFN lookup uses `https://named.peltux.xyz` by default (same as 1.0.2). Override it by copying `Directory.Build.local.props.example` to `Directory.Build.local.props` and setting `NameFnPublicUrl`, or by setting the `NAME_FN_PUBLIC_URL` repository secret for CI. An empty override hides the NameFN button.
