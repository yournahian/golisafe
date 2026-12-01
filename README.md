# GoliSafe

[![Build & Release APK](https://github.com/yournahian/golisafe/actions/workflows/release-apk.yml/badge.svg)](https://github.com/yournahian/golisafe/actions/workflows/release-apk.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)](./LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/yournahian/golisafe)](https://github.com/yournahian/golisafe/releases/latest)

**GoliSafe** is an open-source (FOSS), zero-PII street safety and hazard-aware navigation Android app built for Dhaka, Bangladesh.

## Download & FOSS Distribution

- **Official Download Page (GitHub Pages):** https://yournahian.github.io/golisafe/
- **GitHub Releases (Automated CI/CD APKs + SHA-256):** https://github.com/yournahian/golisafe/releases/latest
- **Obtainium (FOSS Auto-Updater):** Add `https://github.com/yournahian/golisafe` in Obtainium (or tap **Install via Obtainium** on the download page).
- **F-Droid / IzzyOnDroid Ready:** Standard `fastlane/metadata/android/en-US/` metadata and MIT `LICENSE` are included in this repository.

## Automated CI/CD Release (GitHub Actions)

The workflow [`.github/workflows/release-apk.yml`](.github/workflows/release-apk.yml) automatically typechecks, builds the Android release APK, generates `SHA256SUMS.txt`, and publishes a GitHub Release whenever a version tag is pushed:

```bash
git tag v1.0.0
git push origin v1.0.0
```

You can also trigger a release manually from **GitHub → Actions → Build & Release Android APK → Run workflow**.

## Architecture

- **Mobile Client (`apps/mobile`):** React Native (Expo) + Leaflet + live GPS & compass turn-by-turn navigation
- **Backend API (`backend`):** Node.js / Express + OSRM hazard-aware routing + Gemini AI classification
- **Database (`database`):** Supabase PostgreSQL + PostGIS
- **Download Page (`docs`):** Auto-updating static landing page deployed to GitHub Pages

## License

Licensed under the [MIT License](./LICENSE).
