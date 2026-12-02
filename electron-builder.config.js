"use strict";
// Installer settings for electron-builder.
//
// Mac signing has two modes:
//  - With a Developer ID certificate (CSC_LINK + CSC_KEY_PASSWORD) and Apple notarization credentials
//    (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID), the app is signed, hardened and notarized,
//    so it opens on any Mac without a warning.
//  - Without them, it is ad-hoc signed. It still runs, but macOS asks the user to allow it once
//    in System Settings › Privacy & Security.
const signed = Boolean(process.env.CSC_LINK);
const notarize = signed && Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID);

const config = {
  "appId": "com.pewpewstudio.drivemanifest",
  "productName": "Drive Manifest",
  "copyright": "Copyright © 2026 Pew Pew Studio",
  "directories": {
    "buildResources": "build",
    "output": "dist"
  },
  "files": [
    "src/**/*",
    "package.json"
  ],
  // Background threads (query-worker.js, scan-worker.js) can't load code from inside app.asar, so
  // everything they use ships unpacked. scripts/check-package.js verifies this after every build.
  "asarUnpack": [
    "src/core/**",
    "node_modules/exifr/**"
  ],
  "mac": {
    "category": "public.app-category.productivity",
    "target": [
      {
        "target": "dmg",
        "arch": [
          "arm64",
          "x64"
        ]
      }
    ],
    "icon": "build/icon.png"
  },
  "dmg": {
    "title": "Drive Manifest ${version}"
  },
  "win": {
    "target": [
      {
        "target": "nsis",
        "arch": [
          "x64"
        ]
      }
    ],
    "icon": "build/icon.png"
  },
  "nsis": {
    "oneClick": false,
    "allowToChangeInstallationDirectory": true
  },
  "linux": {
    "target": [
      "AppImage"
    ],
    "category": "Utility",
    "icon": "build/icon.png",
    "maintainer": "Pew Pew Studio",
    "vendor": "Pew Pew Studio"
  },
  "publish": null,
  "artifactName": "Drive-Manifest-${version}-${arch}.${ext}"
};

config.mac = {
  ...config.mac,
  // Hardened runtime is required for notarization; with an ad-hoc signature it would stop the app loading its own frameworks.
  hardenedRuntime: signed,
  // Unset = use the Developer ID certificate from CSC_LINK; "-" = ad-hoc.
  identity: signed ? undefined : "-",
  notarize,
};

// ---------- Mac App Store ----------
// Built with `npm run dist:mas`. Needs, from the Apple Developer account:
//  - an "Apple Distribution" and a "Mac Installer Distribution" certificate (CSC_LINK, as one .p12)
//  - a Mac App Store provisioning profile saved as build/embedded.provisionprofile
//  - the Team ID (APPLE_TEAM_ID), used for the sandbox's app group
const fs = require("fs");
const path = require("path");
const teamId = process.env.APPLE_TEAM_ID || "TEAMID";
// The sandbox rights the App Store app asks for: read and write only what the user picks, and remember it.
fs.writeFileSync(path.join(__dirname, "build", "entitlements.mas.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.app-sandbox</key>
  <true/>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${teamId}.${config.appId}</string>
  </array>
  <key>com.apple.security.files.user-selected.read-write</key>
  <true/>
  <key>com.apple.security.files.bookmarks.app-scope</key>
  <true/>
</dict>
</plist>
`);

config.mas = {
  type: "distribution",
  hardenedRuntime: false, // not used by the App Store; the sandbox applies instead
  notarize: false,
  entitlements: "build/entitlements.mas.plist",
  entitlementsInherit: "build/entitlements.mas.inherit.plist",
  provisioningProfile: "build/embedded.provisionprofile",
  category: "public.app-category.productivity",
  // No encryption beyond what macOS provides, so App Store Connect skips the export-compliance question.
  extendInfo: { ITSAppUsesNonExemptEncryption: false },
};

module.exports = config;
