# Drive Manifest

by Pew Pew Studio

Catalog your drives once, then search and browse them offline. A desktop app (macOS, Windows, Linux) for people who keep footage and photos on stacks of external drives.

## What it does

- **Catalog drives.** Tick any number of connected drives, including the Mac's startup disk, or add any folder. Drive Manifest records every file's path, size and dates, along with:
  - photo metadata: camera, lens, ISO, aperture, shutter, focal length, date taken, GPS
  - video metadata: duration, resolution, frame rate, codec, recording date, read directly from MP4/MOV (no ffmpeg needed), plus camera and lens from Sony's clip metadata
  - small JPEG previews
- **No size limit.** Each catalog is a SQLite database on disk, written while the scan runs. Memory use stays flat whatever the drive's size. Tested with 10 million files: the catalog is 1.4 GB on disk and a search takes about 4 seconds.
- **Search everything, plugged in or not.** Search all your drives at once with free text, wildcards (`*.braw`), and filters:
  `kind:raw camera:"x-t5" taken:2024-06 iso:>3200 size:>1gb ext:prproj,aep duration:>60 in:footage drive:archive has:gps -ext:xmp`
- **Browse offline.** Walk a drive's folder tree with rolled-up folder sizes, in list or thumbnail view.
- **See a drive overview.** File types by size, cameras, lenses, files by year, free space at the last scan, and notes about where the drive lives.
- **Compare drives.** See what's only on A, what's only on B, and what changed size. Match files by folder + name (mirrored backups) or by name + size anywhere (reorganised backups).
- **Copies & backups.** Find duplicates across all drives, or list files that exist on only one drive (the ones you'd lose if that drive died).
- **Recognise drives.** A tiny hidden `.drive-manifest-id` file at the top of each drive lets the app tell when it's connected, even if it mounts at a different path.
- **Update automatically.** When a catalogued drive is plugged in, it's rescanned in the background and the app reports what changed. A drive pulled out mid-scan keeps its previous catalog. A drive the app hasn't seen before brings up a "Catalog it?" prompt.
- **Per-drive scan settings.** Each drive has its own switches for automatic updates, metadata, previews, and hidden files.
- **Skip what isn't yours.** Scanning a startup disk skips system areas (`/dev`, `/System/Volumes`, `/Volumes`…) and other mounted drives. An entry that can't be read is skipped and recorded, and the scan carries on.
- **Activity log.** Scans, connected drives, upgrades and every error are kept in the Activity page. Use **Copy report** to copy it as text, ready to send.
- **Export search results to CSV.**

## Where data lives

| | |
|---|---|
| macOS | `~/Library/Application Support/Drive Manifest` |
| Windows | `%APPDATA%\Drive Manifest` |
| Linux | `~/.config/Drive Manifest` |

That folder contains:

- `catalogs/*.db`: one database per drive
- `thumbs/`: previews
- `logs/drive-manifest.log`: the activity log
- `drives.json`: the list of drives

The size of the catalogs and previews is shown at the bottom of the sidebar. A library from an earlier version (when the app was called Shelf) is moved here and upgraded automatically on first launch.

## Run from source

Requires Node.js 20 or newer.

```bash
npm install
npm start
```

Optional: install **ffmpeg** (it includes ffprobe) for metadata from video formats other than MP4/MOV (e.g. MXF), and for video previews on Linux.

## Build the installer

Build each platform's installer on that platform:

```bash
npm run dist:mac     # dist/Drive-Manifest-<version>-arm64.dmg and -x64.dmg
npm run dist:win     # dist/Drive-Manifest-<version>-x64.exe
npm run dist:linux   # dist/Drive-Manifest-<version>-x86_64.AppImage
```

Pushing to `main` builds all three on GitHub and publishes them on the repo's Releases page.

### Mac App Store

`npm run dist:mas` builds a sandboxed App Store version; CI builds it automatically once the App Store secrets are set. Everything needed to set it up and submit it, including the listing text, is in [store/APP_STORE.md](store/APP_STORE.md).

### Mac signing and notarization

With these repository secrets set (Settings › Secrets and variables › Actions), the Mac app is signed with your Developer ID and notarized by Apple, so it opens without a warning:

| Secret | What it is |
|---|---|
| `MAC_CERTIFICATE` | Your "Developer ID Application" certificate exported as a .p12, base64-encoded |
| `MAC_CERTIFICATE_PASSWORD` | The password you gave the .p12 when exporting it |
| `APPLE_ID` | Your Apple developer account email |
| `APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password from account.apple.com |
| `APPLE_TEAM_ID` | Your 10-character Team ID (developer.apple.com › Account › Membership) |

Without them the Mac app is ad-hoc signed, and macOS asks the user to allow it once in System Settings › Privacy & Security.

## Test

```bash
npm test
```

## Layout

```
src/main.js              Electron main process: drives, scanning, IPC, log
src/preload.js           The API exposed to the UI
src/core/scanner.js      Walks a drive, streams files out, reads EXIF, makes previews
src/core/db.js           Catalog database schema and writer
src/core/query.js        Search language → SQL; browse, compare, duplicates
src/core/query-worker.js Runs queries off the main thread
src/core/store.js        Drive list, catalog files, upgrades from older formats
src/core/log.js          Activity / error log
src/core/media.js        ffprobe/ffmpeg helpers (optional)
src/renderer/            UI (plain HTML/CSS/JS, no build step)
build/icon.png           App icon
```
