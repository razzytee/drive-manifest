# Putting Drive Manifest on the Mac App Store

The App Store version is built from the same code as the direct download. It runs in Apple's sandbox, so:

- **Drives are chosen in the macOS picker.** Each drive is picked once and the app remembers it, so rescans, automatic updates, Open and Show in Finder keep working after unplugging and plugging back in.
- **No startup-disk option.** The sandbox can't read the whole disk. Folders on it can still be chosen in the picker.
- **No "new drive connected" prompt.** The sandbox can't see which drives are mounted.
- **No ffmpeg.** The sandbox can't run it. MP4 and MOV video still gets full details (read directly), so this only affects other formats such as MXF.

Everything else is identical.

## 1. Apple Developer account (developer.apple.com/account)

1. **Identifiers › +** › App IDs › App. Description `Drive Manifest`, **Explicit** bundle ID `com.pewpewstudio.drivemanifest`. No extra capabilities needed. Register.
2. **Certificates › +**, twice. Upload a certificate request each time, made in Keychain Access › Certificate Assistant › Request a Certificate From a Certificate Authority › Saved to disk.
   - **Apple Distribution**
   - **Mac Installer Distribution**

   Download both and double-click them to add them to Keychain Access.
3. **Profiles › +** › Distribution › **Mac App Store Connect**. Choose the Drive Manifest App ID and your Apple Distribution certificate. Name it `Drive Manifest App Store`, then download the `.provisionprofile` file.

## 2. App Store Connect (appstoreconnect.apple.com)

**Apps › + › New App**:

| Field | Value |
|---|---|
| Platform | macOS |
| Name | Drive Manifest |
| Primary language | English (U.K.) or (U.S.) |
| Bundle ID | com.pewpewstudio.drivemanifest |
| SKU | DRIVEMANIFEST |

## 3. GitHub secrets

At github.com/razzytee/drive-manifest/settings/secrets/actions:

| Secret | What goes in it |
|---|---|
| `MAS_CERTIFICATES` | Both new certificates exported together as one .p12, base64-encoded (see below) |
| `MAS_CERTIFICATES_PASSWORD` | The password you set when exporting that .p12 |
| `MAS_PROVISIONING_PROFILE` | The .provisionprofile, base64-encoded (see below) |

`APPLE_TEAM_ID` is already set from the Developer ID setup.

**Exporting the certificates:** in Keychain Access › login › My Certificates, select **Apple Distribution: …** and **3rd Party Mac Developer Installer: …** (or **Mac Installer Distribution: …**) together with ⌘-click. Right-click › **Export 2 items…** › .p12, then set a password. Then copy each file as text, one at a time, and paste it into its secret:

```bash
base64 -i ~/Desktop/Certificates.p12 | pbcopy
```

```bash
base64 -i ~/Downloads/Drive_Manifest_App_Store.provisionprofile | pbcopy
```

Change the file names if yours differ.

## 4. Build and upload

Every push to `main`, or **Actions › Build installers › Run workflow**, now also runs an **app-store** job. When it finishes:

1. Open the run's page and download **app-store-package** at the bottom. It's a zip containing `Drive Manifest-<version>.pkg`.
2. Install **Transporter** from the Mac App Store (it's free, made by Apple), sign in, drag the `.pkg` in, and click **Deliver**.
3. After 10–30 minutes the build appears in App Store Connect under **TestFlight**. Install it from TestFlight on your Mac and check that picking drives, scanning, rescanning after replugging, Open and Show in Finder all work.

Each upload needs a new version number. Bump `version` in `package.json`, for example 0.4.0 to 0.4.1.

## 5. The listing

Screenshots in `store/screenshots/` are 2880 × 1800, an accepted Mac size. Upload them in order.

- **Subtitle** (30 max): `Search drives, even unplugged`
- **Promotional text** (170 max): `Catalog your external drives once, then find any photo, clip or project file in seconds, even with the drive on a shelf.`
- **Category:** Productivity (secondary: Photo & Video)
- **Keywords** (100 max): `drive,catalog,offline,search,disk,backup,duplicates,footage,photos,archive,hard drive,ssd,metadata`
- **Support URL:** `https://drive-manifest.netlify.app/support.html`
- **Marketing URL:** `https://drive-manifest.netlify.app`
- **Privacy Policy URL:** `https://drive-manifest.netlify.app/privacy.html`
- **App Privacy:** Data Not Collected
- **Age rating:** answer "None" to everything (4+)
- **Copyright:** `2026 Pew Pew Studio`

**Description:**

```
Drive Manifest catalogs your external drives once. After that you can search, browse and compare everything on them from your Mac, even while the drives sit in a drawer.

Built for filmmakers, photographers and anyone with a shelf of drives.

SEARCH DRIVES THAT AREN'T PLUGGED IN
Every result shows which drive it's on and whether that drive is connected, so you know exactly which one to go and get.

BUILT FOR FOOTAGE AND PHOTOS
Search by camera, lens, ISO, aperture, date taken and location. Previews of photos and clips, viewable offline. Combine words and filters: kind:raw camera:"x-t5" taken:2024-06, or size:>10gb drive:archive.

KNOW WHAT'S BACKED UP
Compare an archive with its backup and see exactly what's missing. Find duplicates across all your drives, and the files that exist on only one drive, before that drive fails.

ALWAYS UP TO DATE
Plug in a catalogued drive and it's rescanned in the background. Unchanged files are skipped, so updates are quick. Each drive has its own settings for metadata, previews and automatic updates.

NO SIZE LIMIT
Catalogs are stored as databases on your Mac, tested with 10 million files on a single drive.

PRIVATE
Nothing leaves your Mac. No accounts, no tracking. The only thing written to a drive is one tiny hidden file so the app can recognise it.
```

**Notes for App Review:**

```
Drive Manifest catalogs folders and drives the user chooses. To test: click + in the sidebar, choose any folder (an external drive is ideal, but a folder with some photos works), then click Scan. When it finishes, search for a file name in Search; this works even after the drive is ejected. Choosing drives uses the standard Open panel with security-scoped bookmarks, so the app can re-read the same drives later. No account or network access is needed.
```

## 6. Submit

In App Store Connect, choose the build that passed TestFlight, set the price under **Pricing and Availability**, and click **Add for Review**. Review usually takes 1–3 days.
