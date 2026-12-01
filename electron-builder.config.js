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
  "asarUnpack": [
    "src/core/query-worker.js",
    "src/core/query.js",
    "src/core/db.js"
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

module.exports = config;
