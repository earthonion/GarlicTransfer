# GarlicTransfer — iOS port

Native Swift / SwiftUI port of [GarlicTransfer](https://github.com/earthonion/GarlicTransfer) for iPhone and iPad, developed by jxz4y as a proposed contribution to the upstream project.

**Alpha — 0.4.100 (build 111)**

GarlicTransfer iOS brings PS5 save downloads, uploads and save processing to iOS using the existing GarlicTransfer Data Transfer protocol and GarlicSaves worker API. It is intended to complement the desktop and Android clients with a native mobile implementation.

This port is pending upstream review. Back up your saves before using Upload: transfers can replace or remove console save data. Firmware and game compatibility vary.


Source snapshot synchronized with [GarlicTransfer-iOS at 099b5a1](https://github.com/jxz4y/GarlicTransfer-iOS/commit/099b5a1b3dd82f41aa7a4f3ef477698040e72dfe). The standalone repository remains the distribution and update source until a maintainer-approved migration is implemented.

## Features

- PS5 discovery on the local network, manual IP entry, console pairing and save browsing.
- Download original encrypted PS5 saves, with game names, title IDs and user information.
- Decrypt, encrypt and resign saves through authorized GarlicSaves workers.
- Saved PSN accounts, 16-character hexadecimal Account ID entry and byte-order display.
- Multi-save upload selection and a searchable destination title picker.
- Local save library grouped by game, ZIP import/export, editable decrypted workspaces in Files and confirmed individual or group deletion.
- Standard and Fast queue processing, job recovery and verified GarlicSaves supporter status.
- Experimental ReRegion and local JB worker support.
- Native appearance settings and community skin palettes.
- Release-based updates and IPA handoff to Feather, LiveContainer or other signing apps.

## Requirements

- iOS or iPadOS 17 or newer.
- A compatible PS5 and iOS device on the same local network, with iOS Local Network permission enabled.
- A GarlicSaves account for remote processing, or a compatible jailbroken PS5 for the experimental local oracle.
- A trusted method of signing and installing an unsigned IPA.

A jailbreak is not required on the destination PS5 when using supported remote-worker transfers.

## Install

Development builds use the filename `GarlicTransfer-iOS-<version>.ipa` and, when available, are published as unsigned IPAs under [Releases](https://github.com/jxz4y/GarlicTransfer-iOS/releases). These are builds of the proposed iOS port, not official upstream releases.

Sign and install the IPA using your preferred trusted signing method. Preserve the existing app data container when updating. Public release updates work without a GitHub token. To use successful GitHub Actions builds instead, add an optional fine-grained token with Actions read-only permission for [jxz4y/GarlicTransfer-iOS](https://github.com/jxz4y/GarlicTransfer-iOS) in Settings → Check for Updates (tap the installed version seven times to reveal Developer updates). Hide developer menu returns to the public release source and retains the token until explicitly removed. Actions ZIPs are verified and unpacked locally before signer handoff. A token with Actions read and write permission can also request a standalone stable or prerelease build from the hidden Developer updates menu after a separate no-job permission probe and explicit confirmation. Read-only tokens do not expose publishing controls. LiveContainer runtime compatibility and the new public update flow still require device verification.

## Configuration

Open **Settings → Oracle** to select the processing backend:

- **GarlicSaves:** authorize the installation with your GarlicSaves account.
- **Local JB Worker — Experimental:** configure a compatible jailbroken PS5 with a reachable payload listener. The local helper is based on upstream GarlicTransfer's [local worker source](https://github.com/earthonion/GarlicTransfer/tree/main/poc/local_worker).

Use **Settings → PSN Accounts** to manage named target accounts. Enter the correct 16-character hexadecimal Account ID for encryption and resigning. Account IDs are not PSN passwords.

## Download saves

1. Locate and pair the source PS5.
2. Open **Download Saves** to browse its save catalogue. The PSN Profiles section shows profile names and lets you copy the Account ID or add it to PSN Accounts in the format used for Encrypt and Resign without downloading a save.
3. Follow any console power-button prompt and select the saves to download.
4. Finish the session after downloading. Original saves appear in the Saves tab and in Files.

## Process saves

Use **Saves → Decrypt, Encrypt or Resign** to import supported files or process existing results. Select the appropriate target account for Encrypt and Resign, then start the queue from Activity.

Decrypted workspaces are available in the iOS Files app. Keep the original backups when modifying a save. Each remote worker input is limited to 80 MiB.

## Upload saves

1. Ensure the destination PS5 is paired and its saved catalogue is current.
2. Open **Upload Saves** and select compatible encrypted or resigned results for one title and target account.
3. Choose the destination title manually or from **Choose from PS5 games**. A blank destination is supported for eligible original linked restores.
4. Review the destination and account, then tap Start transfer to PS5. On the PS5, open **Settings → System → System Software → Data Transfer** and select **GarlicTransfer iOS**.
5. Follow the console instructions and keep the iOS app open during transfer.
6. Verify the resulting save on the PS5 and in the game before removing any backups.

Upload can overwrite or remove console saves. Do not assume a completed network transfer proves the save is accepted by the game.

## Development

The port uses SwiftUI for the native application and a Swift package for shared protocol, archive, account and queue logic.

| Path | Purpose |
| --- | --- |
| `App/` | iOS application, native transfer transport and SwiftUI views |
| `Sources/GarlicCore/` | Swift protocol and save-processing library |
| `Tests/GarlicCoreTests/` | Automated core tests |
| `Scripts/` | Build-time resource generation |
| `project.yml` | XcodeGen application project |
| `.github/workflows/ios.yml` | Unsigned arm64 IPA validation workflow in the repository root |

On macOS with a compatible Xcode and XcodeGen:

```sh
swift test
brew install xcodegen
swift Scripts/GenerateAppIcon.swift
xcodegen generate
xcodebuild -project GarlicTransferIOS.xcodeproj -scheme GarlicTransferIOS \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO ARCHS=arm64 build
```

The [CI workflow](../.github/workflows/ios.yml) also fetches the pinned GPL local worker, verifies its SHA-256 and bundles the application and helper licenses and source notices. Use the same helper-fetch steps for equivalent local builds. No signing credentials are needed to build the unsigned IPA. A successful build produces an Actions artifact. This upstream workflow does not publish releases. It can also be called from another workflow using `uses: ./.github/workflows/ios.yml`; it exposes the `artifact` and `build_number` outputs. A future maintainer-approved release job can download that exact artifact, validate the IPA and attach it alongside desktop and Android assets. No release trigger or publish permission is added here. Public releases and optional Actions updates continue to use the standalone iOS repository. Run the local commands from the `ios/` directory.

## Upstream Integration

GarlicTransfer iOS is developed as a standalone client using GarlicTransfer's existing protocol and worker interfaces.

This contribution places the iOS client alongside the desktop and Android clients. The updater and feedback links intentionally point to the standalone iOS repository pending maintainer approval of an official distribution and support plan.

### Distribution and fork identity

The current bundle identifier is `dev.garlictransfer.ios`. Keep it unchanged for existing standalone installations. Fork builds using the same identifier may replace the installed app when signed with compatible signing identities, and the built-in updater still points to `jxz4y/GarlicTransfer-iOS`. Independent fork distributions should choose a distinct bundle identifier, isolate app data and Keychain access, and explicitly configure or disable the standalone update and publishing paths before distribution. Do not treat a desktop release filename as the iOS internal version. A future official migration should define release naming, monotonic build numbers, trusted repository routing, and a device-tested data migration before changing the existing update channel.

Third-party integration evidence: [GarlicTransferEnhanced v0.4.30](https://github.com/Rival99900/GarlicTransferEnhanced/releases/tag/v0.4.30) successfully built and published an unsigned IPA using an earlier snapshot of this port ([integration commit](https://github.com/Rival99900/GarlicTransferEnhanced/commit/24dacc9ded2f693f7c2d00e39c36fdb)). This confirms build and packaging integration, not physical-device validation or approval of this upstream PR.

## Current limitations

- Alpha software. Complete hardware and firmware coverage is not established.
- Local JB Worker, ReRegion and LiveContainer remain experimental or require further testing.
- Standalone Swift core tests and unsigned device builds passed. The integrated workflow, anonymous updates, signer handoffs and full hardware matrix still require validation.
- iOS background execution is subject to system limits.
- The upstream validation build excludes the optional game-cover URL index by default. Maintainers may opt in with `ENABLE_GAME_COVER_INDEX=true`. No artwork files are bundled.
- Local save deletion preserves separate copies in Files and does not delete PS5 saves or cancel hosted jobs.

See [PRIVACY.md](PRIVACY.md) for data handling and [SECURITY.md](SECURITY.md) for vulnerability reporting. Please redact account identifiers, console metadata, IP addresses and credentials from issue reports.

## Credits and license

GarlicTransfer is originally developed by earthonion and contributors. The iOS port adapts its Data Transfer protocol, worker interfaces and project design in native Swift.

PS5 title names are derived from [andshrew/PlayStation-Titles](https://github.com/andshrew/PlayStation-Titles). The local worker and other third-party components retain their upstream license notices. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### Artwork & Attribution

All game covers, artwork, logos and trademarks belong to their respective owners. GarlicTransfer iOS displays game artwork for identification purposes and does not claim ownership of these assets.

Licensed under GPL-3.0. See [LICENSE](LICENSE).

This contribution is not affiliated with Sony Interactive Entertainment. Upstream acceptance and official release status remain subject to maintainer review.
