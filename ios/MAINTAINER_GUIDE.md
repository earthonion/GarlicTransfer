# GarlicTransfer iOS maintainer guide

Use this guide to get from a clean checkout to a verified build, trace a save through the application, or recover from an interrupted operation. All paths below start at `ios/`. Search for the named types and functions as line numbers move.

**First rule for a support incident** — preserve the user's installation, original save, edited workspace, queue and receipts. A missing row, a missing Files copy and a missing server job have different causes. Establish which one is missing before changing anything.

## Contents

1. [Take over a checkout](#take-over-a-checkout)
2. [Build and run locally](#build-and-run-locally)
3. [Find the owning code](#find-the-owning-code)
4. [Understand the storage contract](#understand-the-storage-contract)
5. [Trace console transfers](#trace-console-transfers)
6. [Trace processing and recovery](#trace-processing-and-recovery)
7. [Maintain Files and imports](#maintain-files-and-imports)
8. [Change the interface safely](#change-the-interface-safely)
9. [Diagnose an incident](#diagnose-an-incident)
10. [Test changes](#test-changes)
11. [Build and verify an IPA](#build-and-verify-an-ipa)
12. [Hand off a change](#hand-off-a-change)

## Take over a checkout

The iOS app was started by [@jxzvyy](https://github.com/jxzvyy) (formerly jxz4y) in [jxzvyy/GarlicTransfer-iOS](https://github.com/jxzvyy/GarlicTransfer-iOS), which stopped with version 0.4.30 in December 2026. It is maintained in the `ios/` folder of [GarlicTransfer](https://github.com/earthonion/GarlicTransfer). This guide is theirs, adapted to this repository. Change the files of this folder directly.

```sh
git clone https://github.com/earthonion/GarlicTransfer.git
cd GarlicTransfer/ios
```

Read [README.md](README.md), [SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md) and [the iOS workflow](../.github/workflows/ios.yml). `PRIVACY.md`, `TERMS.md`, `SECURITY.md` and `THIRD_PARTY_NOTICES.md` have a copy in `App/Resources/` that must stay identical.

A useful first exercise is to trace `Model.startDownload`, `receivedDownloads` and `PublicSaveLibrary.publishDownload` in that order. Next trace `runQueue`, `submitQueueItem` and `commitQueueResults`. These two paths explain why publishing a copy to Files, persisting a job and finishing a console transfer each have separate success conditions.

## Build and run locally

Use a Mac with Xcode, its command line tools, Git, XcodeGen and Python 3.11 or later. The packaging scripts use `hashlib.file_digest`. Match the workflow's Xcode version when reproducing CI. Select it for this shell to avoid changing another project's tools.

```sh
export DEVELOPER_DIR=/Applications/Xcode_26.3.app/Contents/Developer
xcodebuild -version
swift --version
python3 --version
command -v xcodegen || brew install xcodegen
swift test
python3 Scripts/AuditLocalization.py
python3 -B -m unittest discover -s Scripts -p 'test_*.py'
swift Scripts/GenerateAppIcon.swift
xcodegen generate
xcodebuild -list -project GarlicTransferIOS.xcodeproj
open GarlicTransferIOS.xcodeproj
```

Select the `GarlicTransferIOS` scheme and an installed iPhone simulator. Run again on an iPad simulator. For a compile-only check from the same checkout use the following command.

```sh
xcodebuild -project GarlicTransferIOS.xcodeproj -scheme GarlicTransferIOS \
  -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$HOME/Library/Developer/Xcode/DerivedData/GarlicTransferSmoke" \
  CODE_SIGNING_ALLOWED=NO build
```

The app target deploys to iOS 17.0 and targets device families 1 and 2. The Swift package declares its own minimum platforms. Passing package tests does not establish that SwiftUI compiles. The app uses the local `GarlicCore` package, which imports the `CZlib` system library. Keep availability checks around newer APIs. The physical device package includes files added after compilation, so inspect packaging separately.

Regenerate after modifying `project.yml`. Keep target settings, Info.plist properties, URL schemes, fonts, file sharing, deployment target and bundle ID in the specification. Inspect `git status --short` after generation. Stage only intended changes. Generated project files, derived data, helper downloads, local signing overrides, developer credentials and user fixtures stay outside commits.

## Find the owning code

The SwiftUI app owns UI state and integration with iOS. `Sources/GarlicCore` owns reusable policies, wire formats, archive handling and validation. `Tests/GarlicCoreTests` exercises the package. `Scripts` contains tooling, packaging checks and source-level app regression tests.

| Task | Start here | Follow the data here |
| --- | --- | --- |
| App launch and tabs | [GarlicTransferApp.swift](App/GarlicTransferApp.swift) | `GarlicTransferApp` → `Model.init` → `ContentView.tabRoot` |
| Console discovery | `App/LANDiscovery.swift` | `IPv4DiscoveryScope`, `LocatedConsole`, selection in `Model` |
| Pairing | `App/NativePairing.swift` | `ConsoleApprovalStore`, `PairingWire`, worker authorization |
| Download selection | `App/NativeDownload.swift` | `DownloadWire`, `waitForSelection`, `chooseDownloads`, `endDownload` |
| Account selection | `App/AccountIDInput.swift` | `PSNAccounts`, `SaveOwner`, `Model.commitAccounts` |
| Upload review | `App/RegionView.swift` | `uploadBlockers`, `prepareUploadLibrary` |
| Upload transport | `App/UploadLibrary.swift` | `ConsoleUploadContext`, `NativeUpload`, `UploadWire`, `UploadCompletion` |
| Title and region | `App/DestinationTitleField.swift`, `App/RegionView.swift` | `DestinationTitles`, `RegionCatalog`, `GameTitleIndex`, `queueImportedRegion` |
| Artwork and search | `App/GameTitles.swift`, `App/GameCoverThumbnail.swift` | `GameCoverIndex`, resource TSV files and catalogue generation scripts |
| Import and export | `App/SaveDocumentPicker.swift`, `App/SaveImportSnapshot.swift` | `SaveWorkspace`, `DiskSaveIO`, `PublicSaveLibrary` |
| Delete and dependency preview | `App/DeleteSavesView.swift` | `SaveDependencyGraph`, `deletionDescription`, `deleteLocalSaves` |
| Remote processing | [Worker.swift](Sources/GarlicCore/Worker.swift) | `WorkerAPIPolicy.swift`, `WorkerJSONReply.swift`, `QueueProcessing.swift` |
| Commit and recovery | [QueueResultCommit.swift](Sources/GarlicCore/QueueResultCommit.swift) | `Item`, `QueueSubmissionCheckpoint`, `persist`, `flushAcceptedJobCheckpoint` |
| Worker configuration | `App/OnlineSettingsViews.swift`, `App/LocalJBWorkerSettingsView.swift` | `OnlineNetworkSettings`, `LocalJBSession`, `Model.selectBackend` |
| Volunteer state | `App/VolunteerWorkerSettingsView.swift`, `App/WorkerLiveLogView.swift` | `VolunteerWorker`, `WorkerLogFramer`, `HostedJobLogs` |
| Statistics and membership | `App/GarlicSavesStatsDashboard.swift`, `App/SupporterMembershipCard.swift` | `GarlicStatsSnapshot`, `SupporterMembership`, `refreshFreeQueue` |
| Appearance | `App/LocalSkins.swift`, `App/EBTTheme.swift`, `App/AppFontSettings.swift` | `SkinDefinition`, `SkinDocumentPicker`, `IPadTextScaling` |
| Privacy and support | `App/PrivacyMode.swift`, `App/FeedbackReport.swift` | `PrivacyText`, `BugReportDraft`, `NetworkDiagnosticsView`, `TesterDiagnosticsView` |
| Updates | `App/AppUpdatesView.swift` | `AppUpdateCheck.swift`, `UpdateIPADownload`, `FeatherUpdateDownload`, `IPADocumentHandoff`, `IPAExportPicker` |

Use `git grep -n 'func submitQueueItem' -- App` to find an entry point. Search both call sites and definitions. Several actions share `Model`, so a change to a computed property can affect Home, Settings, review sheets and background operations.

## Understand the storage contract

`Model.directory` resolves the current container's Application Support directory and appends `GarlicTransfer`. Persist relative identifiers so the sandbox can move. The following paths are relative to that private root unless explicitly marked otherwise.

| Location | Contents and ownership | Recovery rule |
| --- | --- | --- |
| `queue.json` | Encoded array of `Item` values | Decode and reconcile before cleanup. Preserve unreadable data. |
| `queue-acceptance.json` | Fallback accepted job and member IDs | Treat as sensitive. Retain until the accepted state is durable. |
| `<item UUID>/` | Private input and result generations | Resolve paths from the item. Never choose an output by modification time. |
| `Downloads/<batch UUID>/manifest.json` | Completed console batch and file identities | Restore validates expected relative paths and checks the files exist. |
| `Downloads/<batch UUID>/<file UUID>` | Private downloaded bytes | Keep independent of the user's Files copy. |
| `psn-accounts.json` | Saved profile data | Failed decoding disables unsafe writes. Preserve existing selections. |
| `FilePublications/` | Publication marks, relative location receipts and workspace locations | A moved copy must stay moved across launches. |
| `FilePublicationStaging/` | Private temporary publication data | Remove only the operation's own abandoned temporary files. |
| `SaveIOStaging/` and `UploadStaging/` | Reconstructible working data | Launch cleanup assumes these never hold the sole durable copy. |
| `diagnostic-log.json` and `volunteer-worker-logs.json` | Separate activity and volunteer records | Review before sharing. Preserve different retention policies. |
| Caches → `GarlicTransfer/upload-log.json` | Upload history | The OS can evict this file. Never use it to decide if a job exists. |
| Documents | User-visible copies, workspaces, exports and updates | Files users can rename, edit, move or remove them independently. |
| Keychain | Worker authorization and console approvals | Keep secrets out of Documents, preferences, logs and issue reports. |

### Changing the schema

1. Identify the writer, every reader, the earliest supported fixture and failure behavior on downgrade. Search `Item`, `DownloadedFile`, `PSNAccounts` and the acceptance receipt independently.
2. Introduce a new optional field or implement explicit decoding defaults. A Swift property initializer alone does not guarantee synthesized decoding accepts a missing key.
3. Decode a synthetic older payload without the field. Round-trip the new representation and compare IDs, ownership, batch links, saved output paths and job associations.
4. Inject a write failure. Keep the last readable checkpoint and original bytes. Never replace an unreadable store with an empty store just to make startup succeed.
5. Confirm that relaunch before and after migration is idempotent. If older code cannot read a new format, design the rollback before rollout.

An item UUID identifies stored work. `sourceResultID` links a dependent item to a parent. `batchID` and `remoteBatchID` serve different purposes. A remote batch can have many local rows with one accepted job. `remoteEncryptImage` keeps image mapping metadata. `importSessionID`, `importedAt` and `completedAt` support grouping and chronology. Never substitute a row index, game title or display filename for an identity.

## Trace console transfers

### Discovery and approval

Start with `LANDiscovery` and `LocatedConsole`. Identify the console by its stored host identity. An IP address can change or be reused by a different console. Check local network permission, interface scope, selected host and stored approval independently. A discovery timeout alone does not establish that a pairing is invalid.

`NativePairing` handles the session and `ConsoleApprovalStore` owns approval persistence. `PairingWire` holds protocol-level behavior. Keep credentials bound to their intended service and console. When updating network settings, inspect `OnlineNetworkSettings.origin`, `sameOrigin` and `proxy`, the worker key lookup and the state of outstanding jobs. The default service origin is `https://garlicsaves.com`. A custom origin gets its own Keychain account. Never carry an authorization header into an unrelated download URL.

### Download a save

1. `Model.startDownload` establishes the session context. Follow the selected host, approval, network configuration and transfer state into `NativeDownload`.
2. Separate catalogue parsing from the user's selection. The catalogue supplies title and profile context. `waitForSelection` pauses while the user chooses. `chooseDownloads` and `endDownload` must resolve that interaction once, including cancellation.
3. Follow the selected entries into the private download batch. Check record lengths, progress, termination and the final header. A partial file alone cannot establish completion.
4. Locate the write of `manifest.json`. It marks the batch for later discovery. On launch, `restoreDownloadedFiles` verifies the UUID directory and relative file paths against the manifest. If multiple valid records claim the same file UUID, all conflicting records stay out of selection. The underlying files remain on disk. Check the Files category in the activity log.
5. `receivedDownloads` and `publishDownload` surface the result. Inspect the private batch and Files publication independently if only one copy appears.

For an intermittent disconnect, record the phase, interface change, byte counts, elapsed time and last acknowledged event. `TransferProgressDeadline` distinguishes an idle cutoff from the hard deadline. Progress can move the idle cutoff up to the hard end. Keep the distinction between slow progress and a stalled channel. Test closing while a read is pending and cancelling before the picker returns.

### Prepare an upload

Follow the review UI into `uploadBlockers`, `startUpload` and `prepareUploadLibrary`. An account saved in the app still needs a matching user in the selected console's catalogue. `ConsoleUploadContext.load` uses the host and download root. `UploadLibrary.destinationUser` finds the user of the console. Preparation rechecks the context because console selection or metadata can change during review.

Verify the source type first. An original download, an imported encrypted image and a processed result can have different title and owner evidence. For a missing or ambiguous user, refresh the selected console's metadata through the normal browse path. Never resolve ambiguity by picking the first local profile. Keep explicit title overrides visible and validate them before preparation. Region catalogue labels guide selection. The actual destination identifier and owner used in metadata determine what the app prepares.

`UploadLibrary` builds staging content and metadata. `NativeUpload.snapshot` reads the prepared package. `NativeUpload.run` coordinates discovery, command and data handling. `UploadIdleWatch` tracks pre-payload inactivity, pauses during key requests and stops checking once the payload starts. When changing power confirmation, test manual confirmation, automatic release, cancellation while waiting and stale callbacks after the session ends.

### Interpret completion

[UploadCompletion.swift](Sources/GarlicCore/UploadCompletion.swift) distinguishes three transport outcomes.

| Evidence | Classification | Safe support response |
| --- | --- | --- |
| Expected image or byte totals are zero, counts differ, or final data was never sent | `interrupted` | Investigate preparation and transport before another attempt. |
| Counts match, final data sent, and data acknowledgement arrives | `acknowledged` | Ask the tester to verify the intended account, game and slot on the console. |
| Counts match, final data sent, command acknowledged and data stream ends cleanly | `acknowledged` | Record the acknowledgement path. Verify the result on the console. |
| Totals and final send are complete but acknowledgement evidence is insufficient | `unacknowledged` | Preserve the report and check console state before another transfer. |

A successful transport alone cannot prove that the game loads the save. Preserve both counts and the final event in diagnostics. Do not translate a progress bar reaching 100% into success.

## Trace processing and recovery

### Submission boundaries

`Model.runQueue` schedules work. `QueueWindow.next` prefers known jobs and serializes creation requests. Standard mode allows one job and Fast allows two. Eligibility depends on processing policy and current account state. Statistics do not grant priority. `AdaptiveQueuePolicy` reduces the window after repeated gateway failures or a rate limit. Keep this separate from how many images are grouped into one job.

`BatchDecryptPolicy.maxCount` is 20. Its ZIP size limit is `WorkerClient.maxRemoteInput`. Image grouping has additional rules for names, account, operation, title overrides and individual retries. Trace the actual selected members when testing the boundary. Twenty selected saves need not form one job.

| Constant | Value in the implementation | Meaning |
| --- | --- | --- |
| `WorkerClient.maxInput` | 80 × 1,024 × 1,024 bytes | Boundary for ordinary multipart submission |
| `WorkerClient.chunkSize` | 10 × 1,024 × 1,024 bytes | Requested chunk length for larger staged uploads |
| `WorkerClient.maxRemoteInput` | 1,024 × 1,024 × 1,024 bytes | Client-side upper check for the remote file path |
| `DiskSaveIO.blockSize` | 256 × 1,024 bytes | Bounded file copy block |
| `SaveInputBudget` | Derived from available memory and the caller's ceiling | Advisory limit for buffering |

These values describe distinct code paths. Archive format, available disk, device memory and service policy can reduce the practical limit. Avoid promising support for a large save from the largest constant alone. For size-related changes, test one byte below, exactly at and one byte above each applicable boundary with generated fixtures. Avoid allocating the largest possible buffer to test arithmetic.

### Remote job lifecycle

1. `submitQueueItem` resolves the operation, source and eligible batch. It writes every member as `submitting` before calling the service. If persisting that state fails, stop before the POST.
2. `WorkerClient.submit` checks authorization-related limits and input properties. Small inputs use a staged multipart file. Large ones stage chunks before the job creation request. Distinguish a chunk preparation failure from a lost job creation response.
3. The creation request targets `api/v1/jobs`. Transport loss, a timeout or a malformed success response can leave acceptance unknown. `decodeCreatedJob` validates the response. Never add an automatic second creation request to recover a lost response.
4. `QueueSubmissionCheckpoint.record` binds the accepted job to all members. If the checkpoint write fails, the fallback receipt can carry the acceptance through relaunch. If both writes fail, preserve the live process and known job information. Stop new work while resolving storage.
5. `pollQueueJob` tracks the known job. A polling error or failed result download does not establish a terminal worker failure. Check `WorkerJobFailed` and distinguish explicit failure from interruption.
6. Follow `completeQueueFile` into `commitSingleQueueResult`, `completeImageBatch` or `completeDecryptBatch`. Validate ownership, expected result membership, filenames and archive layout before exposing results.
7. `commitQueueResults` constructs a new generation and persists output paths and completion times. `reportCompletedResults` handles post-commit presentation. A warning copying into Files must not cause a second server submission.

### Read queue state without damaging it

| Observed state | Interpretation | Next check |
| --- | --- | --- |
| `pending` | Local input awaiting eligible work | Source availability, account and scheduling |
| `submitting` without a job | Acceptance unconfirmed | Matching receipt, service-side evidence and current session. Hold new submissions. |
| `known` | Service job association exists | Poll or retrieve that same job under the correct origin. |
| `failed` | Failure path recorded | Inspect the bound job, lack of output and all other batch members before explicit retry. |
| `local-interrupted` | Local execution stopped | Review backend selection and explicit requeue controls. |
| `saved-input` | Retained input outside active processing | Confirm intent before returning it to pending work. |
| `done` | Result committed | Check the exact output, publication receipt and Files location. |
| Unknown phase | Possible schema mismatch | Preserve the record and investigate its writer before allowing destructive actions. |

`QueueSubmissionCheckpoint.restore` handles a fresh installation with no checkpoint and no receipt. It rejects a receipt without its queue and rejects duplicate item IDs. An acceptance can be applied to the complete matching set of unconfirmed members. A partial match is an error. A receipt with no unconfirmed matching members does not override an already advanced checkpoint. `flushAcceptedJobCheckpoint` persists recovered work before clearing stale acceptance data.

`QueueResultCommit.commit` synchronizes staged files and moves them into UUID-named generations under each job. Before checkpointing starts, a failure can clean the new temporary generation. Once writing begins, either checkpoint may be durable. Leave generations intact until a readable checkpoint identifies the referenced outputs. `removeUnreferenced` only handles recognized generated directories for known IDs. Never run broad cleanup on launch when decoding or reconciliation fails.

### Local work and background execution

The backend selector, console transfer settings and volunteer controls represent separate decisions. Review `backendSwitchIdle`, `canStartLocalHelper`, `selectBackend` and `runLocalQueue` together. Test a pending item, a bound remote job and a local interruption. Preserve the association between a known job and its original service. Test stopping and reopening the app without switching modes automatically.

[BuildRenamedLocalHelper.sh](Scripts/BuildRenamedLocalHelper.sh) is the packaging source of truth. It rebuilds the helper from the pinned upstream revision, and the workflow checks its length, magic and SHA-256 and copies its license and source information. If verification fails, investigate the source revision and the actual artifact. Do not loosen the digest check, substitute an unreviewed download or change the pin as a troubleshooting shortcut.

`Model.launch` manages active work. `WorkExecutionLease` tracks the short background task and newer continued processing where available. Expiration, app suspension, cancellation and a server rejecting a job have different consequences. Verify that work ends once, UI flags reset and durable state still supports recovery. The OS controls background time. Keep long disk operations off the main actor, forward cancellation to detached work, and recheck item identity after suspension.

## Maintain Files and imports

### Import a fresh snapshot

A document picker URL can refer to an external provider. Keep security-scoped access for the duration of the copy. `SaveImportSnapshot.copy` resolves fresh resource values, coordinates external reads and stages the current file. Re-selecting a filename after deleting and recreating it must use the new bytes. Avoid caching a previous picker URL as proof that a file exists.

Inspect `SaveWorkspace.roots` for the expected directory structure. `archiveSelected` handles multiple selected workspaces. `prepareEncryptionBatch` maps workspace inputs into an image batch. Keep original folder names and service result names distinct. For collision tests use same-named saves in separate groups, names differing only in case, Unicode names and one intentionally malformed archive. Check both the surviving input and the resulting membership map.

### Publish a copy

`PublicSaveLibrary` is an actor. `initialize` creates the visible categories Downloads, Decrypted, Encrypted, Resigned, Imports and Exports. Private receipts distinguish a previously published copy from one awaiting publication. `PublishedSave.directory` checks path components during directory creation and workspace lookup. Reject links and non-directory components. Never follow a substituted public folder to locate a private input.

Downloads are grouped by game and title, owner and batch. A collision can add a UUID prefix. A recorded location therefore carries more information than a reconstructed display name. Legacy receipts can require matching names and bytes. Never infer that an arbitrary file belongs to the app from a matching title alone.

Decrypted workspaces can contain user edits. `publishWorkspace` handles legacy extracted folders and records the actual workspace location. `workspaceURL` resolves the recorded game and slot. If the user moves a workspace, import its current folder instead of silently recreating the old one. `writeWorkspaceExport` copies into private staging, checks cancellation and moves the finished ZIP to Exports. Preserve an existing export on collision.

### Review a deletion

1. Start with a disposable fixture. Inspect the confirmation text and the transitive closure from `SaveDependencyGraph`. Include child jobs, completed results and all originals the action would affect.
2. `deleteLocalSaves` checks device protection state, availability and private path structure. It checks linked public locations in a validation pass before the removal pass. Each removal rechecks its target.
3. A recorded download is compared with the private original. A same-sized replacement with different bytes blocks deletion. Move the changed public file somewhere safe before deliberately retrying. If the user already moved it, do not search unrelated locations.
4. A workspace is editable. Explicit removal of a tracked workspace can include its edits. Export anything worth retaining before confirming. A download byte comparison cannot establish whether the user wants to keep workspace changes.
5. After public cleanup, persist the revised queue and clean private data for the confirmed entries. Inspect partial cleanup warnings. A multi-file operation across Files and private storage is not a single filesystem transaction. Concurrent edits, lock transitions and a storage failure between passes still require testing.

For support, never prescribe removing the app, clearing all data or manually editing the checkpoint as a first step. Preserve edited copies independently before any deliberate recovery attempt.

## Change the interface safely

### Navigation

`GarlicTransferApp` owns the long-lived model through `@StateObject`. `ContentView` observes it. The Home, Saves, Activity and Settings tabs use independent navigation stacks. `settingsPath` holds typed routes. A periodic stats refresh, discovery event or log entry should update visible data without replacing the navigation owner.

To add a Settings page, add a stable `SettingsPage` case, link by value and register its destination on the existing stack. Pass the existing model or a stable ID to the destination. Keep mutable status, array positions and freshly generated UUIDs out of route identity. For a disappearing page, reproduce it while background updates occur. Look for conditional parent replacement, explicit path mutation, a changed `.id` or dismissal attached to an unrelated state transition. Test a back swipe and opening the same page twice.

### Localization and privacy

SwiftUI uses `model.uiLocale`. Dynamic messages go through `AppLocalization`. Update all five `App/Resources/<language>.lproj/Localizable.strings` files for English, Spanish, French, Brazilian Portuguese and Simplified Chinese. Language codes are `en`, `es`, `fr`, `pt-BR` and `zh-Hans`. Auto uses system preferences.

1. Search for an existing English key, including punctuation. Reuse only when the meaning and context match.
2. For a new dynamic string, preserve placeholder counts and types. Register a matching template if it travels through `translatedMessage`. Keep service data literal. Translate only known local reasons inside wrapped errors.
3. Run `python3 Scripts/AuditLocalization.py`. Review advisory candidates individually. A file attachment name or formal license name can stay literal. A pass establishes matching resources and placeholders, not idiomatic translations or valid layout.
4. Switch languages while the page is open, reopen it and relaunch. Check narrow devices, large text and iPad split view. `DeviceCopy` uses device family for wording. Do not infer device type from width.
5. Test Privacy Mode on and off. `privateReport` always strips credentials and adds identifying-data redaction in private mode. Inspect screenshots, pasteboard content, exported logs and feedback preview independently. A search field may still display the user's query.

When visible credits or licensing change, compare the bundled legal text with root documents. Preserve the README design and synchronize `README.es.md`, `README.fr.md`, `README.pt-BR.md` and `README.zh-CN.md` for changes to public instructions. Keep internal investigation details and build progress out of user documentation.

### Appearance and app icons

The default icon is `Branding/ChristmasGarlic.png`; Angel Garlic and Enhanced Garlic are alternates. `AppIconSettingsRows` displays and verifies the selection. `Scripts/GenerateAppIcon.swift` writes the PNG sizes and `Scripts/VerifyAppIcons.py` checks them in the built app.

The artwork under `Branding` has SVG and WebP assets. `GenerateAppIcon.swift` reads the WebP sources to generate the native icon sets, previews and explicit PNG fallbacks. Editing an SVG alone does not change the packaged app icon. Keep artwork, previews, asset names, generated PNGs, plist declarations and tests synchronized. Preserve the original compositions. Check both phone and tablet declarations after third-party signing as well as before it.

For fonts or skins, inspect `AppFontSettings`, `LocalSkins`, `SkinDefinition` and `EBTTheme` together. Verify persistence across relaunch, invalid skin input, contrast in both schemes, accessibility sizes and iPad scaling. Keep the app usable if an optional font or user-provided skin is missing.

## Diagnose an incident

Start from the report written by **Report a problem** in the app. Record the build, device family, OS, visible operation, backend, last successful step, reproduction rate, sanitized error and whether the state survives relaunch. Use generated files for reproductions. Never attach real account IDs, worker credentials, source URLs carrying access tokens, pairing approvals, user saves or unreviewed logs.

| Symptom | First evidence to collect | Next action |
| --- | --- | --- |
| No console appears | Permission, local interface, discovery scope, selected console | Check `LANDiscovery` and network diagnostics before considering a pairing change. |
| Paired console appears as another device | Cached identity versus discovery identity | Check selection and source filtering. Preserve existing approvals. |
| Account missing during upload | Selected host and matching catalogue user count | Refresh metadata for that host. Recheck the review state and preparation. |
| Game does not see an uploaded save | Acknowledgement type, target account, title and slot | Verify on the console. Avoid an automatic second upload. |
| Queue stops after submitting | Phase, presence of a job, receipt availability | Reconcile acceptance before allowing another submission. |
| HTTP 429 | Which endpoint, cooldown and retry information | Respect the service timer. Distinguish authorization polling from submission limits. |
| Gateway error after submission | Creation versus status lookup, known job association | Preserve uncertain state. Resume only confirmed work. |
| Known job returns 404 | Bound origin, authentication and `remoteJobUnavailable` | Retain the job. A missing response alone cannot establish failure. |
| Result appears in app but not Files | Private output existence, publication receipt, protection state | Check whether the user moved it or publication failed. Preserve edits. |
| Workspace cannot be opened | Receipt, category, actual folder type and location | Select the moved folder through import. Never silently repoint to a sibling. |
| Queue unavailable on launch | Decode, duplicate IDs, acceptance receipt and protected data availability | Preserve the files. Reproduce on synthetic data before considering a migration. |
| Settings returns to a parent | Selected tab and route before and after a background update | Check stack identity, owning state and explicit dismissals. |
| Update never appears | Workflow event, branch, conclusion, artifact expiry and installed build | Compare eligibility logic with the exact GitHub run. |
| New icon missing | Generated image source, plist entries and installed app after signing | Compare the original IPA with the re-signed package. |
| Log line appears truncated | Delimiter, fragmented UTF-8 and byte count | Test `WorkerLogFramer` with split input. An oversized line is discarded until its newline. |

### Reproduce without production data

Create two temporary files with equal length and different bytes, a small nested folder, and a second folder with the same display name. Give each a fresh UUID in the test. Write separate copies into a fixture root and preserve an independent original. Record checksums before the operation and compare them after success, cancellation and failure. Use an isolated test container for destructive paths. Keep production storage out of test cleanup code.

For remote cases, exercise the decoder and state transition with fixture responses. Model an accepted job, a malformed response, an interrupted response, a throttled request, a confirmed terminal failure and a result download interruption separately. Never simulate an unknown result by repeatedly submitting a real save.

## Test changes

### Automated checks

Run from `ios/`. A filter is useful while iterating. Run the full suite before handoff.

```sh
swift test --filter QueueSubmissionCheckpointTests
swift test --filter PublishedSaveTests
swift test --filter WorkerLogFramerTests
swift test
python3 -B -m unittest discover -s Scripts -p 'test_*.py' -v
python3 Scripts/AuditLocalization.py
git diff --check
git diff --cached --check
```

| Area | Regression starting points under `Tests/GarlicCoreTests` |
| --- | --- |
| Session selection and transport | `DiscoveryScopeTests`, `PairingWireTests`, `DownloadWireTests`, `UploadWireTests`, `UploadCompletionTests` |
| Save import and integrity | `DiskSaveIOTests`, `ExternalEncryptedImportTests`, `WorkspaceTests`, `SaveOwnerTests`, `PublishedSaveTests` |
| Batch membership and recovery | `BatchDecryptTests`, `QueueSubmissionCheckpointTests`, `QueueResultCommitTests`, `QueueWindowTests`, `SaveDependencyGraphTests` |
| Identity and catalogue | `AccountIDInputTests`, `PSNAccountsTests`, `RegionTests`, `DestinationTitlesTests`, `GameTitleIndexTests` |
| Network and service state | `OnlineNetworkSettingsTests`, `WorkerAPIContractTests`, `ServerLoadPolicyTests`, `PriorityProcessingTests` |
| Presentation and support | `SkinImportTests`, `BugReportDraftTests`, `ActivityLogRetentionTests`, `WorkerLogFramerTests` |
| Distribution | `AppBuildVersionTests`, `UpdateIPATests`, `PublicUpdateTests`, `FeatherImportLinkTests`, `LiveContainerImportLinkTests` |

Source checks in `Scripts/test_UploadAccountReview.py`, `test_UpdateHandoffIntegrity.py` and `test_SavePublication.py` guard specific wiring. Refactors may change their text matches. Read the failed assertion and inspect the runtime behavior before adjusting one. Keep a behavioral test at the lowest practical layer. For a filesystem bug, assert the untouched bytes as well as the thrown error.

### Manual acceptance matrix

Use copies of saves the tester is authorized to use. Back up the test destination before a console transfer. Keep one unmodified control sample outside the app. Record platform, build, steps, expected behavior and actual behavior for each case.

| Scenario | Exercise | Acceptance condition |
| --- | --- | --- |
| Fresh launch | Launch with no accounts, queue or receipts | Empty state is usable. No invented pairing or submitted work appears. |
| Upgrade | Install over a test installation with saved preferences, profiles and a known job | Settings and IDs survive. The job resumes without another creation request. |
| Same-path replacement | Replace a published download with equal-length different bytes. Select its parent with linked results for deletion. | Validation blocks the group before removing linked copies. Both versions remain recoverable. |
| Files relocation | Move a published copy and restart twice | No unwanted duplicate appears. Private input remains usable. |
| Failed export | Cancel before the final move or inject a staging failure | No partial ZIP appears in Exports. Earlier exports remain intact. |
| Reimport | Delete and recreate a disposable provider file at the same path | Import reads the current file without relaunch. |
| Queue interruption | Stop at staging, after creation and during result commit in separate fixtures | Resume respects the last durable state. No duplicate work or missing referenced result. |
| Batch sizes | Test 1, 20 and 21 eligible items, then a repeated name and mismatched owner | Grouping stays within count and size limits. Each output maps to exactly one input. |
| Network change | Disconnect after selection, during payload and before acknowledgement | Accurate incomplete state, bounded wait and preserved local originals. |
| Device protection | Lock during a Files operation and unlock | A denied read cannot overwrite the protected data. UI permits safe recovery. |
| Navigation | Leave a nested Settings page open through stats refresh, scene changes and rotation | Route and edits remain stable until deliberate navigation. |
| Language and text | Switch each language in compact width and iPad split view, then increase text size | Actions remain reachable and placeholders render correctly. |
| App icons | Choose each icon, relaunch, then install an update. | The chosen icon stays. |
| Updates | Download a build twice, then a second build of the same version and a prepared package | Earlier packages remain available. Prepared files stay isolated. |
| Signing | Install a re-signed test build on both device families | Launch, alternate icons, Files access, permissions and update handoff work. |

Run VoiceOver through selection, account review, confirmation and cancellation. Check that counts and destructive consequences are spoken. Verify tab focus and dismissal behavior after failed work. Test actual console pairing, background behavior, device storage protection and sideload installation on hardware. A simulator or parser test cannot cover those paths.

## Build and verify an IPA

### Version and build number

The app carries the version of the release tag, or `MARKETING_VERSION` of [project.yml](project.yml) without a tag. The build number follows it, `(major * 10000 + minor * 100 + patch) * 10` (0.4.31 is build 4310). `AppBuildVersion(release:)` computes the same number in the app, which is how an installed app knows that a release of the project is newer.

The workflow never runs on a push. `build.yml` calls it for a release tag; it can also be started by hand from the Actions tab. If tests end without a runner or steps, inspect the run annotations first: a cancelled job with no checkout has no compiler diagnosis. Otherwise inspect the earliest failing command.

### Packaging order

1. The `personal-helper` job rebuilds the local helper from the pinned upstream source.
2. The `build` job selects Xcode 26, checks the legal copies and the translations, runs the Python checks and `swift test`.
3. It adds the helper with its license and source notice, generates the icons and the Xcode project, and compiles a Release arm64 app without Xcode signing.
4. `VerifyAppIcons.py --prepare-app` installs the icon files before signing. Nested code is signed first, then the app is ad-hoc signed. Editing the plist or a resource after signing invalidates it.
5. The IPA is packaged, then checked by `IPADistribution.py` (structure, metadata, executable, identity) and `VerifyAppIcons.py --ipa`.
6. For a release tag the same file, `GarlicTransfer-iOS-<version>.ipa`, is attached to the release.

Never add a signing key to a build. Installation needs a signer such as SideStore, AltStore, Sideloadly or iloader.

### Verify the exact downloaded file

Use the original artifact filename and the matching source revision. Generate the PNGs from that checkout first. Set `ipa` to the absolute downloaded file path, `version` to the expected marketing version and `build` to the expected numeric build. Run from `ios/` on macOS. The commands below create a new inspection folder and leave the IPA unchanged.

```sh
set -eu
: "$ipa" "$version" "$build"
swift Scripts/GenerateAppIcon.swift
python3 Scripts/IPADistribution.py "$ipa" --version "$version" --build "$build"
python3 Scripts/VerifyAppIcons.py --ipa "$ipa"
shasum -a 256 "$ipa"
inspection=$(mktemp -d)
ditto -x -k "$ipa" "$inspection"
app="$inspection/Payload/GarlicTransferIOS.app"
codesign --verify --deep --strict --verbose=2 "$app"
codesign -dv --verbose=4 "$app"
plutil -p "$app/Info.plist"
for file in garlic-local-worker.elf garlic-local-worker-LICENSE.txt garlic-local-worker-source.txt
do
  test -s "$app/$file"
done
shasum -a 256 "$app/garlic-local-worker.elf"
for language in en es fr pt-BR zh-Hans
do
  test -s "$app/$language.lproj/Localizable.strings"
  plutil -lint "$app/$language.lproj/Localizable.strings"
done
for font in Regular SemiBold Bold
do
  test -s "$app/Rajdhani-$font.ttf"
done
printf 'Inspection folder %s\n' "$inspection"
```

Compare the digest to the exact raw artifact and build log. A wrapper ZIP has its own digest. Compare the helper to the hash in the pinned fetch script. Check the signature description for ad-hoc signing. Verify `CFBundleIdentifier` equals `dev.garlictransfer.ios`, `CFBundleShortVersionString` agrees with `GarlicBuildVersion` and `CFBundleVersion` agrees with `GarlicBuildNumber`. Review `MinimumOSVersion`, `UIDeviceFamily`, the executable name, local network privacy description, file sharing and both icon dictionaries. Confirm the app's actual executable is a nonempty device binary.

The icon checker expects four PNG sizes per icon, 120, 180, 152 and 167 pixels, with no alpha channel. Keep the matching generated sources when investigating byte differences across machines. Verify the re-signed package separately if the installer changes metadata. A matching pre-install checksum cannot prove that a third-party signer preserved the bundle.

### Trace an update that does not appear

`ActionsUpdateCheck.latestProjectBuild` reads the latest release of the repository named by `ActionsUpdateCheck.repo`. It needs an asset named `GarlicTransfer-iOS-<version>.ipa` with its GitHub SHA-256 and size. `UpdateIPADownload` then checks the size and the digest before the IPA is offered to a signer. Versions up to 0.4.31 looked at a repository that no longer exists: those users install one newer version by hand.

## Hand off a change

### Review and submit

```sh
git status --short --branch
git diff --stat
git diff --check
git diff
```

Stage the specific source, tests and applicable documentation. Review `git diff --cached` in full. Check for account data, real save fixtures, console addresses, generated assets, new permissions, version drift and unrelated edits. Say in the commit which checks ran and which need a Mac or a device.

### Roll back without destroying user data

For an isolated code regression, review `git show <commit>` and dependencies first. Prepare a revert with `git revert --no-commit <commit>` in a clean checkout, inspect the result and run tests before committing. Reverting a reader after a schema migration can strand newer data. In that case preserve the compatible reader and correct the writer in a forward fix. Repository rollback and recovering a customer's data are separate operations.

### Evidence for the next maintainer

- Record the branch, tested commit, documentation commit if different, version and verified build number.
- Explain the reproduction, root cause, affected data and smallest change that fixes it.
- List the exact commands and results. Distinguish source checks, compiled tests, a signed package, simulator observations and physical-device evidence.
- Link the run and verified artifact. Record digest, signing type, helper verification, resource checks and any artifact expiry or authentication requirement.
- Name remaining risks and a concrete next test. A report that says only “works” leaves the next maintainer unable to reproduce the result.

### Example investigation

A user says a decrypted result disappeared after moving a folder. First determine whether the queue row still says `done`. If it does, inspect the private output reference without touching it. Next identify whether the public copy was a ZIP wrapper or a workspace, then inspect the corresponding receipt and ask where the folder moved. If the user edited the moved folder, preserve and import that folder. Recreating a workspace from the untouched private ZIP would lose the edits in the user's working view. Reprocessing the original would also submit unnecessary work.

Reproduce with a synthetic workspace, a single edited byte and a moved folder. Relaunch twice. Verify the app leaves the moved copy untouched, the original result remains available and importing the edited folder reads the edited byte. Add a focused regression before changing publication or migration behavior. This sequence isolates storage, publication and selection problems without involving a live console or service.
