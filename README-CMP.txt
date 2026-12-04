GarlicTransfer - Locate PS5 Cleanup (v0.4.22)
Source: earthonion/GarlicTransfer main 65fe5f85132596575ff466534a0fc7116bfdc646

LOCATE PS5
The Pairing column has Pair, Paired and Re-Pair buttons with short hover notes.
Pair and Re-Pair use the normal pairing flow for that exact console.
Right-click a saved pairing and choose Forget to clear only that console's
pairing records, including its previous firmware records. It then shows Pair.
Remember PS5 pairing keeps its existing behavior and restart requirement.
A console can be the JB helper or the OFW target, with one role at a time.
Escape and both Cancel buttons use the same pairing cancellation. If cancel
fails, the pairing window stays open so you can retry. An old reply cannot
close a new pairing window.
If Forget removes only some firmware records, Locate refreshes the pairing
status and keeps the error message visible.

PRIVACY
The sidebar Privacy checkbox sits directly above the connection status.
Its hover note explains what is hidden. The Settings duplicate is removed.
If saving the Privacy setting fails, use Retry to save the same choice.
Personal details stay masked while the save is pending or has failed.
Save filenames remain visible. The setting applies inside GarlicTransfer.
Standard Wi-Fi and Ethernet names, network profile, IPv6 status and channel
stay readable. Custom adapter names are masked in the summary and the profile
confirmation. Address tooltips, network errors and personal details stay hidden.

DECRYPTED WORKING FILES
New working copies use %TMP%\GarlicTransfer\save-editor on Windows.
Linux and macOS use a private folder for the current OS user under system temp.
Closing a workspace waits for its cleanup. Replacing it removes the previous
copy after the new decryption succeeds. A failed or cancelled replacement keeps
the current workspace. App shutdown cancels save jobs before releasing owned
temporary files. Active file operations retain their files until they finish.
A locked file may remain in temp. Its cleanup error does not stop shutdown
or prevent cleanup of other workspaces.
After extraction and validation, the editor keeps the decrypted files and drops
the temporary ZIP. Export ZIP builds a new archive from the current files,
including saved edits. Opening a combined save group no longer packs a ZIP first.
For individual file exports, choose a location outside GarlicTransfer's temporary
workspaces. Closing the editor keeps your originals and exports saved outside them.
Existing cache folders from older builds in AppData are not automatically erased.

TESTING
Close GarlicTransfer before replacing resources/app.asar from the Resources ZIP.
The update contains only app.asar. Other installed resources stay in place.
Function notes use short labels, such as Function = Forget Pairing.

PREVIOUS SAVE LIST CHANGE
GarlicTransfer - PS5 to PC Save List Fix (v0.4.21)
Source: earthonion/GarlicTransfer main dad7aa1d01efaa408ffa85910e44985a1c5a0b11

CONSOLE SAVE BROWSER
Browse Console Saves uses the connected PS5's current game folders and sizes.
Old local filenames no longer appear as if they were the console's live files.
The transfer catalogue lists game folders; save filenames arrive during download.
Download the game again to receive its current files, including newly added saves.
A small info marker identifies an existing local copy for the same account/game.
Its contents may differ from the PS5. Re-downloading asks before replacing files.
Matching filenames are replaced, new names are added and other local files remain.
Local files and PC-to-PS5 trees retain their normal file lists and actions.

TESTING
Close GarlicTransfer before replacing resources/app.asar from the Resources ZIP.
That ZIP contains only app.asar; other installed resources stay in place.
This patch retains upstream networking and has no experimental IPv4 or capture changes.
Function notes use short labels, such as Function = Local Copy Info.

PREVIOUS CMP CHANGE NOTES
GarlicTransfer - CMP Rebased Source (v0.4.20)
Source: SkillerCMP/GarlicTransfer main 44126f8eb4167804335894c8558e6e6302daed0f (v0.4.20)
Original CMP base: 5e9b61a6fff60efcc52ca72a82d821ad6abbb402
Official runtime: earthonion/GarlicTransfer v0.4.20 (5e9b61a6fff60efcc52ca72a82d821ad6abbb402)
The fork's existing additions and version values are preserved.

CURRENT REBASE
The uploaded Decrypted Export Fix source was rebased onto SkillerCMP main
44126f8, including its seven newer commits. Our desktop additions remain.
Linux now exposes the selected adapter's IPv6/network status in Locate PS5.
The upstream Android port and APK build workflow are included unchanged.
The Android app is separate; our desktop additions have not been ported to it.
See REBASE-REPORT.md for the comparison and validation of this source package.

DECRYPTED ZIP EXPORT
Export decrypted ZIP builds from the current decrypted workspace, including
saved edits, replaced files, added files and deletions. This applies to single
saves and game-wide decryption. Each export uses the current workspace again.
Prepared encrypted Resign results keep their existing export process.

ACCOUNT AND FINISH CLEANUP
An automatic account prompt waits for account-list changes that start while
its account lookup is pending, then checks the updated list before opening.
Finish confirmation updates its buttons and session notice without refreshing
the save trees. Existing busy checks and reboot confirmation still apply.

ACCOUNT PROMPTS AND SESSION RECOVERY
Deleting a saved Account ID rearms its prompt for a later successful save
download. Only Not now or dismissing the prompt suppresses another offer
for that app session; saved and already-known accounts are checked afresh.
Removing one account preserves Not now choices for other IDs. Closing the
account-name dialog also settles its pending offer so the queue can continue.
A downloaded batch keeps the PS5 session open for additional selections.
Local Files now shows Finish download session while that session is open.
It uses the existing confirmation and DisconnectPS5 process, which reboots
the console. Ending the session restores local actions without an app restart.
The user filter, Refresh and Decrypt controls reflect the same busy state as
the save actions. Rejected filter changes restore the displayed owner, and
a late Finish failure cannot unlock or overwrite a newer active download.

PRIVACY AND ACTION CLEANUP
Privacy monitoring pauses while the checkbox is off. Turning it on masks the
page immediately with one activation scan. Detached controls restore their
original labels so later reuse remains correct.
Game Actions share an index of each source/user/platform/game group. Selection
and busy updates reuse menu availability; opening and choosing actions still
resolves their current state. Group actions include saves hidden by search.
ZIP inspection results are reused only within the current operation, with
file identity checks before reuse. Later operations inspect their files anew.
Internal Resign skips the unused combined decrypted ZIP; ordinary Decrypt
and decrypted Export retain their archives. Cancel reaches LocalFolder
traversal and ZIP inspection, and cancellation remains an operation error.

UDP DISCOVERY
Windows can report a rejected UDP discovery probe as WinError 10054. This
notification no longer ends the entire discovery scan: listening continues
on the same route and other routes, and found consoles remain available.
The scan keeps its timeout and closes every socket. Other receive errors
still report normally. This fix applies inside the discovery receiver.

GAME ACTIONS
Each game's folder has an Actions menu for Decrypt all & edit, Decrypt all
and export, Resign all, Export all and Upload all to PS5. These actions cover
all saves for that user, platform and game, including saves hidden by search.
PS4 matching .bin companions are included once with their main save.
Resign all uses the same account picker and Export ZIP/Move result choices.
LocalFolder saves must be resigned into an account folder before uploading.
Changed groups, conflicting names or incomplete results report an error.
Original saves remain in place. Individual save Actions are still available.

RESIGN POPUP
Resign opens an account picker with saved accounts and Other for a manually
entered Account ID. This choice is independent of the editor's Use current
ID setting. The ready result offers Export ZIP or Move to account folder.
Move saves the resigned copy under Saves/<AccountID>/<GameID>, creating
missing folders, and offers to save an unknown Account ID with a name.
The original remains in place. Cancelled export dialogs and destination
conflicts keep the prepared result available for retry without another job.
Existing local/online worker, PS4 companion and ReRegion rules still apply.

PRIVACY MODE
The Privacy mode checkbox below Settings in the sidebar saves immediately.
Personal account, console, network, absolute-path and activity-log fields
are blurred; account and console dropdowns use neutral labels and hover text
is hidden. Save filenames, game names and relative editor paths stay visible.
Raw editor contents remain blurred because they may contain personal
metadata. Actual values, save files and transfer settings remain unchanged.
Saved privacy mode applies before the interface first appears. Copying logs
while it is on copies a neutral message instead of personal details.
Windows file dialogs and external windows are outside the app's masking.

FILE ACTION CLEANUP
PS4 export, backup and replacement resolve companions again when the action
starts. External and legacy uploads use the same strict pairing validation
before staging. Every supported sdimg_ and non-prefixed naming style remains
available; ambiguous or shared companions report an error.
Replacement rollback checks the installed file's identity and timestamps
before restoring a backup. Detected newer edits or path changes stop
restoration of that file; the backup is retained and a storage warning logged.
The original operation error remains available if rollback has a conflict.

PS4 PAIRING AND IMPORT CLEANUP
Storage, upload, export and download share strict PS4 image/key matching.
SAVE + SAVE.bin, sdimg_SAVE + SAVE.bin and sdimg_SAVE + sdimg_SAVE.bin remain
supported, including mixed case. Ambiguous aliases or shared companions
report an error without renaming or removing existing files.
Encrypted-save import retries temporary cleanup locks. Persistent cleanup
problems appear in the activity log without failing an already saved result;
an actual import failure or cancellation still reports its original error.

DEMO FIXTURES
Account, user and console examples in the tests use synthetic values. The
SQLite template was rebuilt with a demo profile and compacted to remove old
profile data. Tests check its expected demo rows and database integrity.
User-provided param.sfo files, saves and personal metadata are not included
in these packages. Existing public upstream protocol captures are retained.

CLEANUP
LocalFolder refresh shares filename lookups and bounded headers within that
refresh. Jobs and later refreshes validate files again. In a 100-save PS4
fixture, game-folder reads dropped from 101 to 1 and header opens from 400 to
200. Normal encryption and LocalFolder publishing share result validation.
The local helper also shares complete image/key publication for encrypt and
resign, and reports specific folder, file, duplicate-name and limit errors.
Temporary folder removal retries brief locks and handles Windows readonly
files. A leftover backup logs a cleanup warning after successful publication;
it does not report the save download as failed. Existing files, timestamps,
rollback protection and the current layout remain in place.

MERGED DOWNLOADS
PS5 to PC downloads replace matching filenames and retain the other files
already in the account/game folder. Publication stages a merged folder before
the atomic swap; failure restores the previous folder. PS4 images and their
matching .bin companions are checked together. Ambiguous file identities or
unsafe paths report an error before changing the existing folder.

FILE DATES
Save-file rows show Date modified immediately before Size. This is the local
file's modification time, not a claimed in-game creation time. A downloaded
file may show its download time. Unknown remote dates use a dash. Existing
file timestamps survive merged downloads, and ZIP rows identify archive time.

LOCAL PS4 WORKER
The included PS5-hosted local helper supports PS4 decrypt, encrypt and resign
alongside PS5. PS4 jobs require the helper's advertised PS4 capability; older
helpers are rejected before uploading a PS4 job. Images and sealed-key .bin
companions are transferred and returned together. Main filenames may use or
omit sdimg_. Account IDs keep transfer-folder order in the app and convert
only at the platform's worker boundary. Existing online worker behavior stays
available. This is PS4 save processing on a PS5 helper, not a PS4-console ELF.

USER AND SYSTEM GROUPS
Save trees group each user into PS5 and PS4, then games and files. Empty system
groups are omitted. Platform groups share the existing selection, expansion,
actions and size totals. Other experimental content stays in its own group.

LOCALFOLDER
Saves/LocalFolder stores mixed encrypted saves, PPSA/CUSA folders and ZIPs.
Choose LocalFolder in the User selector to browse it like an account. Open
LocalFolder opens that storage folder. The normal save Actions menu provides
decryption, editing, export, replacement and resigning; there is no separate
inbox panel or automatic processing when selecting the source.

LocalFolder is a storage source, not a PSN account. Original inputs remain
there when resigning or encrypting a copy into the selected account's normal
Saves/<Account ID>/<Game ID> folder. Direct upload requires an owned ready
save. Real ownership still changes through decryption and encryption.

PS4 detection checks the encrypted image with its matching 96-byte pfsSKKey
companion. The two-byte keyset value is read without limiting it to 0x0A.
ZIP inspection reads bounded headers; it does not extract full saves merely
to identify the platform. Detected platform follows the decrypted workspace
through encryption. PS4 processing uses the selected local or online worker.
Unknown entries remain browsable, and mixed
PS4/PS5 ZIPs must be separated before processing.
PS4 saves appear as one main-file row. The matching .bin stays associated
automatically for decryption, resigning, export, backup and replacement.
Encryption publishes the image and its .bin together as one logical save.
Both NAME + NAME.bin and sdimg_NAME + NAME.bin are supported. The sdimg_
prefix is optional; storage and exports preserve the original main name.
The existing Encrypt Your Save picker for already-decrypted external inputs
keeps its PS5 metadata rules. PS4 editing here starts from decrypting a PS4
save through Local files or LocalFolder.

GAME SIZE TOTALS
Game rows in the save trees add up their displayed save-file sizes. This
supports the folder-based library and upload lists without a stored aggregate
size. Refreshed, replaced and search-filtered files update the displayed total.
Console catalogue entries without file details keep their advertised size.
The total uses the existing scan result and performs no extra file reads.
All previous account-order, storage and live progress changes remain included.

ACCOUNT ID ORDER
Current accounts, saved accounts, selectors and save-storage folders use the
same 16-digit Account ID order as Data Transfer. Reading param.sfo interprets
ACCOUNT_ID as an eight-byte little-endian value and preserves leading zeroes.
An ID read from a decrypted save therefore matches its transfer folder ID.

PS5 encrypt and resign requests convert that ID to the SFO byte order only
when submitting the worker request. Local and remote PS5 jobs use the same
conversion. PS4 requests keep their existing numeric ID order because the
PS4 worker performs its own conversion. Use current ID and batch encryption
follow these rules as well. Names and folder IDs are never byte-reversed.

Existing saved accounts are retained. Older entries added from param.sfo may
have used raw SFO byte order; remove and re-add those accounts from a save or
the completed-transfer prompt. Their origin was not stored, so existing
manual and transfer-derived IDs cannot safely be reversed automatically.
The original save files are not modified by reading or saving an account.
All previous folder-storage and live byte/speed/time progress changes remain.

DOWNLOAD BYTE PROGRESS
Activity Log shows the current kept file with received bytes, total bytes and
percentage, plus recent download speed and estimated time remaining for that
file. Estimates begin after enough data has arrived and use a bounded recent
sample, so they adjust with connection speed. While waiting for the first
sample, the log shows Estimating time. After ten seconds without an update,
it shows Waiting for data instead of counting down during a stalled read.
Updates use the existing streaming download, are limited to about
two per second, and update one log line per file instead of flooding the log.
The live count is included when copying the Activity Log.

Counts reflect file payload bytes; transfer-record padding is excluded. Large
PKG files above 4 GiB are supported. Skipped non-PKG companion payloads keep
their normal ignored-file messages. A file reaches completed state only after
its partial file has been successfully renamed. Failed or canceled transfers
keep the last received count with an interrupted state.
All previous folder storage, account offers and worker settings are retained.

SAVE STORAGE
This test build uses the v0.4.20 source and runtime with folder-based saves.
Choose Save storage in Local files or Settings. The choice is saved; changing
it opens that location without moving or deleting existing files.
Local files, external encryption, LocalFolder and PC to PS5 share it.

The selected folder contains:
  Saves/<16-digit PSN Account ID>/<PPSA or CUSA Game ID>/<encrypted files>
  Saves/LocalFolder/<mixed encrypted saves, game folders or ZIPs>
  Transfer-Metadata/<Console ID>/manifest.json

Local files reads the current account/game folders directly. It does not load
console manifests or the original SQLite database to decide which files exist.
Adding, replacing or removing an encrypted file is reflected on refresh.
Empty, temporary, backup, linked and case-conflicting files are excluded or
reported. PS4 images require their matching .bin companions. A bad unrelated
account folder reports a warning without hiding other readable accounts.

Console manifests now store console/device information, full user/account
profiles and required registry values only. New captures/writes use version 2
and contain no saves list or completion revisions. Existing version 1 profiles
are accepted; their old saves section is ignored. Merely browsing Local files
does not rewrite them. The next console profile capture/write removes that
obsolete section without changing save payloads.

Completion remains checked while downloading or resigning: unfinished results
stay in staging and completed files are published together. After publication,
the folder is the source of truth. Without a permanent expected-file list,
Garlic cannot determine that a valid game slot was later deleted manually.
Folder names do not resign encrypted data; another owner still requires the
existing decrypt, param.sfo update and encryption process.

DOWNLOAD SESSION DATA
During an active PS5 to PC session, the original SQLite database, catalogue,
registry capture and transfer headers are held in temporary storage so more
saves can be selected. Finish, cancellation, errors or disconnection release
that session data. Node also owns the temporary parent and removes it after
a forced backend exit. Cleanup does not need to wait for the app to close.
Completed Saves folders and the console profile remain.

The remote browser keeps its catalogue while the session is active. It clears
that copied list and selections when the session actually ends. Local files
can refresh read-only after completed download batches without restarting;
editing and replacement controls retain their transfer locks.
Experimental non-save transfers retain their legacy metadata when explicitly
chosen; the ordinary save workflow does not retain the original database.

PC TO PS5
The selected current files supply sizes, hashes and newly generated transfer
headers. Garlic builds fresh SQLite metadata and registry snapshots in
session staging for those files, using the receiving console's real profile.
PSN Account ID matching remains separate from the eight-digit console-local
user ID. Missing receiving profiles are fetched from the selected console;
an unrelated or unreadable cached profile cannot hide Local files.
Multiple selected PS5/PS4 games for one receiving account are supported.
Changing storage invalidates pending upload selections and stale operations.

The stored userInfo.target_owner value is a captured console flag. It is not
the current destination selector and does not filter Local files. Generated
upload metadata uses the selected receiving user and sets its target_owner
flag in that temporary database.

STORAGE CLEANUP
The Classic and CMP trees use their current Browse, Select and Edit controls.
Old hidden save tables and unused upload-staging helpers remain removed.
Folder scans use fresh operation-local directory lookups and file checks.
There is no permanent save catalogue to rebuild or synchronize.

LocalFolder operations validate the selected item before processing.
Background replacement refreshes catch errors and ignore outdated status
updates. Original files, backup and rollback checks remain in place.

SAVED ACCOUNTS AFTER DOWNLOAD
After a successful PS5 to PC save session finishes, Garlic offers to save any
unknown downloaded accounts. The offer uses the real PSN Account ID associated
with the completed save, not the console-local user ID. Enter a display name
and Save, or choose Not now. Existing naming and duplicate-name checks apply.
Known accounts are skipped, and each account is offered once per app session.
Only owners of downloaded saves are offered; listing users or fetching upload
metadata does not create account offers. Active transfers and other dialogs
are not interrupted. Added accounts appear in the Resign selector without
changing the current account, selected target or Use current ID setting.
Saving an account does not itself decrypt or resign a save.

WORKER MODE
Use GarlicWorker and Use Remote Oracle represent the same choice in the two
layouts. Changing either saves that boolean immediately and keeps both controls
in sync. Restarting restores the last saved choice. Other Settings drafts are
not saved by this action, and an active job keeps its original backend.

FUNCTION NOTES
Function notes contain only a short purpose, for example Function = Load Saves,
Function = Build Metadata or Function = Publish Save.

LOCAL SAVE ACTIONS
Each encrypted save file has one Actions dropdown with the same options as
right-click: Select save, Decrypt & edit, Upload to PS5, Decrypt and export,
Export, Replace and Resign. Both menus use the same action provider.
The menu supports keyboard navigation, Escape and current busy-state guards.
Closed or replaced menus ignore late clicks and keyboard events. Both layouts
use the same transfer and save-operation locks for their local actions.
Classic menus use the app's background, border and focus colors when a skin
does not define its own menu colors.

Browse, Select and Edit are separate steps in Classic and CMP skins.
Selecting a file opens Select with its details and save controls. Decrypt &
edit opens Edit; Back returns to Select, then Browse. External decrypted
workspaces can enter Edit directly and return to Browse without a selection.
Unavailable steps stay disabled. Only the active step and skin's file tree
are visible, so the duplicate Classic frame no longer appears below CMP.
Fixed navigation controls are cached, and tree busy states update only when
the shared lock changes, avoiding repeated searches and tree updates.
Function notes remain short, such as Function = Library Step.

UPSTREAM QUEUE UPDATES
The v0.4.18 worker-log deduplication and v0.4.19 queue-position messages remain
available for transfer-key requests and online save jobs.

UPSTREAM REGISTRY UPDATE
The v0.4.17 Japanese PS5 registry-transfer support is retained. Downloaded
account registry values stay in each new console manifest and are emitted
into temporary upload staging. Legacy libraries retain their original
Transfer-Metadata/user-registry.json path. The two new
SQLite test fixtures close their database handles before temporary cleanup.

UPSTREAM SAVE LIST UPDATES
Local files has Search saves for game names, title IDs, filenames, users and
entry IDs in both tree and Classic layouts. Escape clears the search.
Legacy local listing reuses size/mtime-validated file digests from
Transfer-Metadata/hash-cache.json. Uploads, imports and exports continue to
verify file content with fresh hashes. Our editor, batch PPSA, account, skin,
folder and local-worker additions are retained.

INSTALL
Extract the full Windows package into a new folder and run GarlicTransfer.exe.
For the Resources package, close GarlicTransfer and merge the resources folder
into its installation, replacing app.asar and all included Python files.
Keep the complete Resources update together: the new dt_console_manifest.py
and dt_console_upload.py are required alongside the updated backend, layout,
library and metadata helpers, the new dt_storage.py and matching v0.4.20 helpers.
The local worker payload is rebuilt for PS4 support. The bundled Python
runtime is unchanged.
External skins remain in their own folders.

LOCAL WORKER NAME
The local payload calls sceKernelSetProcessName("GarlicWorker.elf") at startup.
Its packaged filename remains garlic-local-worker.elf for automatic deployment.
A naming failure is logged and does not prevent the helper from starting.

RECENT ADDITIONS CLEANUP
The packaged Windows network script is read once; adapter checks stay fresh.
Console-name updates compare discovered entries before copying the cache.
Repeated identical busy states skip theme-button scans and attribute writes.
Update prompts cancel queued preparation after Later or page disposal.
Startup completion uses one cleanup path. Function notes use short labels,
such as Function = Skin Loading.

Returning from Windows adapter settings queues a fresh status check when active
work finishes. Late startup update replies cannot replace a newer manual check.
Folder scans check for cancellation during traversal and save planning.
External encryption reuses its own validated scan within that operation;
each new operation starts a fresh scan so later edits are detected.

STARTUP SKIN DISPLAY
The main window stays hidden until its saved skin and layout are applied.
MOD skins also wait for their stylesheet before the first visible paint.
Missing or failed skins show a usable fallback. Startup has a bounded
fallback so a failed renderer cannot leave the window hidden indefinitely.
Mascots keep their existing loading behavior and do not block startup.

EDITOR LAYOUT
Decrypted files open in Hex. Select Text to edit UTF-8 when it can be converted
back to the exact same bytes. A UTF-8 BOM is preserved. Files with invalid UTF-8
or CR/CRLF line endings stay in Hex. Saving an untouched file skips the write,
and Save & encrypt can still encrypt it.
Large files open in the same editor. Use the mouse wheel to scroll or drag the
scrollbar to move through the whole file. Go to offset and Find use positions
in the edited file. Your edits stay in the draft as you scroll. Text mode checks
the whole file for a lossless UTF-8 conversion before switching. Select All
covers the loaded section. Use Export file to copy the whole file to disk.
Saving a large file streams the result to a temporary file alongside the
original. Keep enough free space for one copy of the edited file.
Text Find selects matches by their position in the original text, including
after Unicode characters. Moving through the file tree updates only the
previous and current rows.
Go to offset uses the current edited file length, including unsaved additions
or removals. Incomplete hex and empty drafts show a message without moving
the cursor. Escape closes the editor's More menu first; another Escape then
closes the editor after the usual unsaved-change check.
The current-account reader uses the named ACCOUNT_ID field in param.sfo.
A fresh folder scan is shared by the header, account reader and batch planner;
file changes are picked up on the next scan. Hex Find searches the edited
draft, advances to the next match and wraps around. Byte counts are coalesced
while typing and do not rebuild the byte array for each keystroke. Popup reset
and busy-control handling are shared. Batch failures report once with the
affected save name. Function notes use short labels such as Function = Read Account.

The information line shows Saves / Files / Current Account / Game ID / Game Name.
Use current ID, Target account and Add Account are underneath it. Add Account
is beside the target selector and appears only for a current ID that is not
already saved. The existing right-click Add Account action remains available.
Game names use the bundled title catalog, including for externally opened
workspaces, and stay present after file edits and replacements.

The decrypted file tree uses the full workspace width. Click a file to select
it; double-click, press Enter or choose Edit file from its right-click menu to
open the editor popup. Find, hex offsets, Replace file, Export file, Save changes
and Save & encrypt remain available. Closing a dirty editor asks before
discarding its draft. Switching Text/Hex keeps the draft and its dirty flag.
Save & encrypt closes the popup after saving, leaving job progress and Cancel
available in the main window.

Right-click a file, folder or empty tree area for Add Account or ReRegion.
Add Account uses the existing account naming and duplicate-name checks.
ReRegion shows the current PPSA and asks for its replacement. Apply commits
the target; Cancel keeps the previous choice. Leave it blank to clear the
pending title change. The chosen target is shown below the account controls
and is applied during encryption. Batch mode applies it to every save.
ReRegion is also available in More. Local mode can retain or replace the
keystone. GarlicWorker mode requires the target PPSA and region keystone.

LOCAL WORKER SHUTDOWN
Closing GarlicTransfer requests shutdown of each compatible local helper used
by this app session. Account-name saves and any approved close decision finish
first. The app cancels and drains its current save request before contacting
the helper. Canceling the close keeps the helper running.

The updated helper advertises its process-instance ID and a local shutdown
listener on TCP 9024. The app verifies that identity before requesting shutdown.
The helper stops new work, releases interrupted network waits, and finishes
save unmounting, credential restoration and temporary-file cleanup. It joins
its local threads and exits normally. The existing remote worker and an
independent oracle on 9022 are not stopped.

An older helper must be restarted with this updated payload once before
automatic shutdown is available. An unreachable console or replaced helper
is reported without sending a stop command to another process. Forced app
termination or loss of the network cannot guarantee remote shutdown.

PPSA TITLE CHANGES
In Local files, open a save and choose ReRegion from
the right-click menu or More. Leave Replace with blank to keep the existing
title, or enter PPSA followed by five digits and Apply. Encrypt and Resign can apply the new title
while keeping the current Account ID or using the selected target account.
To resign with Use current ID, first decrypt that selected save so the app can
read its current Account ID.

Garlic validates param.sfo and changes all complete matching source PPSA
references inside its used metadata values. This includes TITLE_ID, CONTENT_ID,
SAVEDATA_DIRECTORY and binary SFO metadata. It then rebuilds the encrypted
PS5PARAM metadata through the existing save engine, including CoW saves.
Malformed, conflicting or zeroed SFO data is rejected. Game payload files are
not searched or modified by the title change.

A changed title exports a new encrypted ZIP. It does not replace the original
save or its transfer metadata. Extract the new save into a folder named with
the target PPSA, then add that folder through the existing upload workflow.
The Upload button blocks sending the original entry while a different target
PPSA is selected. Decrypted workspaces retain their original metadata.

Local mode supports a PPSA change with the original keystone or a replacement.
If the save does not appear on the console, replacing the keystone with one
from the destination region may be required.
With GarlicWorker enabled, enter the target PPSA and select or drop its PS5
keystone. Decrypt a save from the destination region and use its
sce_sys/keystone file. Supported replacements are 96 or 1024 bytes.
Garlic prepares a private copy with the new PPSA and keystone before using the
normal encryption job. An encrypted input is decrypted first. Original files
are retained. Preparation skips original-container sidecars and reuses the
validated folder scan. A remote batch shows the local-worker requirement
before ReRegion setup. Game compatibility still needs a console test.

BATCH PPSA CHANGES
Open a decrypted workspace containing separate save folders, each with its own
sce_sys/param.sfo and chives.json. The editor shows the save count and an
Encrypt all button. Select one target PPSA to apply it to every save, or leave
the field blank to retain their original titles. Use current ID preserves
each save's own Account ID; choosing a target account applies it to all saves.

The local worker encrypts each save separately and the app collects their
results in one ZIP under PPSA#####/encrypted-filename. Extract that ZIP and
add the PPSA folder through the existing upload workflow. Batch export never
replaces the selected original save. Sources and chives.json are unchanged;
the existing worker updates each save's real SFO during encryption.

Each save needs its own valid metadata. Shared metadata, overlapping save
folders, missing account data and duplicate output names are rejected before
jobs start. The app builds the ZIP beside the chosen output and replaces it
only when complete. Canceling removes partial files. Batch export requires
local worker mode. Single-save workspaces and hosted worker jobs keep their
existing behavior.

CONSOLE TYPE
Locate currently reports PS5 for both standard and Pro systems when that is
the type returned by discovery. No automatic Pro model inference was added.

WINDOWS RESIGN DATABASE FIX
Resign metadata reads close their SQLite connections before returning or
retrying with a local copy. The resign tests also close their fixture and result
connections before temporary-folder cleanup. This fixes Windows metadata.db
file locks without suppressing cleanup errors. The resign files match the
reported CI commit 23c7d02746d1cf58959fea1411d8d49d215e6674 before this fix.

FIND PLAYSTATIONS
Locate PS5 lists each discovered console's name, type, IPv4, firmware,
Console ID and saved pairing status.
Choose JB for the local helper. This fills both JB helper PS5 IPv4 and Local
oracle IP; it does not change Use GarlicWorker or the transfer console.
Choose OFW for the transfer console: Source PS5 for PS5 to PC, Receiving PS5
for PC to PS5. Scanning alone does not assign a console or start a transfer.
On Windows, open Locate PS5 to check the PC adapter, network profile and local
IPv6 status using the buttons beside Source/Receiving PS5.
Adapter settings opens Windows Network Connections and identifies the adapter.
Right-click that adapter, open Properties, check Internet Protocol Version 6
(TCP/IPv6), and click OK. Returning to Garlic refreshes the network status.
Allow local network access opens temporary transfer ports for this session
on Public and Private networks. These controls stay on Locate PS5.
Settings / Oracle / Maximum JB firmware defaults to 13.60. PS5s at or below
the limit can be selected as JB; higher or unknown firmware cannot. Set a
new limit, such as 14.22, and Save Settings when a newer firmware is supported.
Manual IPv4 discovery uses the same list. Existing selections are kept during
rescans, and console roles are locked while a transfer or save job is active.
Pairing shows Paired for this firmware, Pair again for pairing saved on another
firmware, Not paired when none is saved, or Unknown if it cannot be checked.
Pairing retains the 32-byte approval value from the console's Data Transfer
request, keyed by Console ID and firmware. Connections use the current IPv4;
the saved pairing is selected by identity rather than by its address.

FINDER CLEANUP
Console details are normalized before selecting roles or comparing identity.
Console ID capitalization and extra spaces in Type do not change selection.
If an IP reports another console, the list, sidebar and pairing panel require
an OFW selection again before starting a transfer. Existing files are retained.
Settings and the finder share the same maximum-JB-firmware validation.
Pairing statuses use a single lookup batch for each refresh and update their
cells directly. The pairing format and handshake are unchanged.
Paired indicators use the selected skin's success color.
Changing the discovered firmware clears cached live-transfer approval so the
next transfer starts a fresh session. A prepared upload uses the new firmware
and fresh-session flags while retaining its selected user, files and metadata.
Settings saves preserve newer firmware-limit edits made while saving, and late
results from older saves cannot replace the latest status or draft.

EDITOR FILE TREE
Edit your save now groups decrypted files into expandable folders.
Garlic keeps chives.json visible for export and protects it from editing,
replacement, addition, and deletion in every save folder. If existing metadata
is malformed, the tree shows which save needs attention. Restore a known-good
workspace or decrypt the original again before encrypting.
Right-click a file and choose Replace file to select a replacement on your PC.
The selected workspace file keeps its original name and folder location.
Cancel leaves it unchanged. Replacing the file currently open in the editor
asks before discarding unsaved text; edits to another open file are retained.
Use Save & encrypt or Export files to keep the updated save.

SHARED SAVE STORAGE
Local files opens the configured Saves folder automatically. Use Save storage
to choose its parent library folder; this is the only normal storage picker.
Ready saves belong under Saves/<16-digit Account ID>/<PPSA or CUSA Game ID>.
Keep mixed, unassigned or encrypted ZIP input in Saves/LocalFolder.
These folders contain encrypted saves, not arbitrary game files.
Same-account Save & encrypt can replace a selected save with a recovery backup.
Changing its account exports a separate copy and preserves the original account
folder. Matching PS4 .bin sidecars stay associated with their save container.
Upload to PS5 selects that title from the shared library. PC to PS5 can select
multiple titles, and ZIP export includes their required files without changing
the originals. The destination profile still has to match the real PSN owner.

ENCRYPT / DECRYPT
Under Local Files, click Encrypt Your Save to choose a decrypted ZIP, or drop
a decrypted folder or ZIP on the button. A working copy opens in Edit your save.
To open an encrypted save, use Decrypt another save directly above it or drop
one encrypted ZIP there. The Use GarlicWorker setting selects remote or local
processing. Garlic asks before replacing an open workspace with unsaved edits.
Each decrypted save needs chives.json, sce_sys/param.sfo and sce_sys/keystone.
Use the editor's current ID or a saved account. ReRegion accepts an optional
keystone in local mode and requires the destination keystone with GarlicWorker.
Save & encrypt writes the encrypted result to the selected Save storage library,
under its account and game folders. There is no second destination picker.
Cancel keeps the editor open. Changing Save storage refreshes the library and
guards pending operations against stale paths. Garlic reads the source account
and PPSA from the save root param.sfo and uses the chosen account and region.
Garlic checks required metadata and output-name conflicts before encryption.
Existing saves and conflicting .bin companion names are reported before the
worker starts.

LOCAL SAVE PROCESSING
With Use GarlicWorker off, Decrypt/Encrypt/Resign use your local PS5.
Enter the local PS5 IPv4 address and start its ELF payload listener on 9021.
Local mode does not require a Server URL or server key.
With Use GarlicWorker on, the existing Server URL and key are used instead.
The bundled combined helper provides transfer keys on 9022 and local save
jobs on 9023. It is sent when needed; an existing compatible helper is reused.
Local inputs are packed and validated before helper startup. Each file and
its complete packed archive must fit below 4 GiB.
Results become available only after complete receipt and successful completion.
The saved-account updates do not change the helper binary or save-processing code.

SAVED ACCOUNTS
The current account appears beside the target selector in the save screens.
Known accounts show their saved name; hover over it to see the full hex ID.
Accounts without a saved name still show their hex ID.
Add Account beside Target account or in the right-click menu opens a Name dialog.
Enter a name and press Save or Enter.
Cancel or Escape closes it without adding an account.
Settings / Saved accounts has Account ID, Name and Remove columns in its own
scroll area. Type directly in the Name field; it saves after a short pause.
Enter or leaving the field saves immediately. There is no separate Edit button.
Saving keeps the same text box, focus, caret and any newer text being typed.
Failed name saves keep your draft and show the error beside that name.
Other accounts can still save. Press Enter or edit the failed name to retry.
Errors from an older request do not invalidate newer text. Corrected names
continue saving, and reverting to the saved name clears the obsolete error.
Names are limited to 64 characters. Add and Rename show "Name already in use."
for matching names, ignoring capitalization and surrounding spaces.
Blank names use the Account ID. Existing lists remain readable.
Failed additions keep the Name dialog open for correction and retry.
Confirmation prompts use a native app dialog to avoid the Windows input-focus
issue associated with browser confirm pop-ups. Cancel keeps the current data.
Choose Display name or Account ID for the target selector in Settings.
Use current ID starts checked and keeps the save's existing account when
encrypting. Uncheck it to choose a saved target, or leave Choose account
selected to enter a target ID manually in the save action.
The target applies to Encrypt, Save & encrypt and Resign in local and remote
modes. Save & encrypt applies the target during encryption; no separate resign
step is needed. These controls are also available before decrypting a save.
Removing the selected account restores Use current ID. Checking Use current ID
remembers your saved target for when you uncheck it again.
The list, names, display preference and target selection are saved automatically
in account-list.json in the application's user-data folder. Existing saved
accounts remain available after updating the app.
Closing or quitting waits for pending account-name saves. If saving fails,
choose Keep editing to correct it, or Discard unsaved names and close.
New transfers, discovery and imports wait while the final name saves finish.
Existing jobs can complete normally. Keeping the app open restores controls.
Close checks follow the current app page after a reload; old replies are ignored.
An unreadable account-list.json is preserved in an exclusive recovery backup
before a later change replaces it. Failed backups prevent replacement.
Recovery files are beside it, named account-list.json.recovery-<id>.bak.
Recovery retries recheck the source before replacement. If it was manually
changed or repaired, saving stops and asks you to restart GarlicTransfer.

LOCAL ADDITIONS CLEANUP
- Transfers and save editing share helper startup and connection checks.
- Cancel stops the app request and waits for cleanup before another save job.
- Remote deadlines cover uploads, status requests, polling and result downloads.
- A busy helper port waits for readiness without deploying another helper.
- User filters reuse the loaded shared-storage inventory.
- Refresh and file operations still validate current files and selected titles.
- Workspace details and account IDs share one folder walk without stale caching.
- Edited files use unique staging; failed writes preserve the original file.
- Add files checks conflicting names before copying and rolls back its new
  files if copying or the final workspace refresh fails.
- Failed storage exports and upload preparation clean up their owned files.
- Generated temporary files are released after their consumers finish; open
  workspaces remain available while editing, exporting or running save jobs.
- Original saves, recovery backups and user-selected folders are preserved.
- Existing temporary folders from earlier app sessions are not swept.
- Function notes remain short, such as Function = Workspace Scan.

Cancel or timeout closes the app request. A PS5 or remote worker may finish
its current processing after the app disconnects.
Save changes updates the decrypted workspace; encrypt or export files to keep
those edits. Closing or replacing a generated workspace releases its temporary
files after confirmation, including confirmation for unencrypted saved edits.

EXTERNAL SKINS
Choose a skin in the left sidebar below USER - source saves.
The skin selector and small Open/Reload buttons are sidebar-only; the
Appearance card has been removed from Settings. Garlic Classic remains available.
Spicy Garlic, Chill Onion, Onion, Green Onion and Evil Onion are included.
Each now uses skin.json and mascot.png; all share one tree stylesheet.
The sidebar Open button opens %root%/Skins beside GarlicTransfer.exe.
External skins now load only from that folder. Copy any existing AppData
skin folders into it to keep using them; nothing is moved automatically.
Copy the provided skin-template/my-onion folder into that opened folder.
Edit its skin.json name/colors and replace mascot.png with your PNG.
Click Reload in the sidebar, then select My Onion. No rebuild is needed.
Version 1 skin files contain JSON and PNG only.
Missing colors use light/dark defaults. Bad files report a message while
other skins load. Missing artwork uses the Spicy Garlic mascot. Low-contrast
text palettes fall back to readable defaults. A removed selected skin shows
Garlic Classic without deleting the saved preference.

INCLUDED FOLDER CHANGES
Saves/<16-digit PSN Account ID>/<PPSA or CUSA>/<encrypted-save-files>
Saves/LocalFolder/ (mixed saves available in the LocalFolder user view)
Transfer-Metadata/<Console ID>/manifest.json
Other Needed Data/ (support files, backups and staging)
Save folders contain payloads only. Local files uses the shared account/game layout.
Multi-file Add save folder uploads and short function notes remain included.
The tree uses the existing Garlic download, upload, editor, import/export
and resign workflows. Source-user filters do not change upload destination.
Complete-save staging and completion tracking are included. CMP Fix All is not added.

SKIN OPTIMIZATIONS
- Mascots load only for the selected skin, rather than every listed skin.
- Unchanged definitions and artwork reuse bounded caches.
- Edited, deleted and invalid files are rechecked with normal fallback behavior.
- Same-layout skin changes and Settings navigation do not rebuild save trees.
- Scroll, focus, expanded branches and selections stay in place for color changes.
- Warnings have a separate expandable list and stay visible after saving.
- Skin options sort by display name, with Garlic Classic first.
- Function notes use short identifiers such as Function = Skin Loading.
- Existing skin format, %root%/Skins and NAME-TO-LONG remain supported.
- All previous skin, folder and upload changes are included.

TREE CLEANUP
- Files match exact normalized user, game title and entry ID; no cross-entry fallback.
- Shared tree adapters replace duplicate upload/local wiring and repeated searches.
- Upload checkbox changes update selection and labels without rebuilding trees.
- Unchanged tree data reuses existing DOM while callbacks use current records.
- Changed inventory restores expansion, scroll and matching focus when possible.
- Local/global busy state consistently controls filters and tree actions.
- Keyboard context menus open once; latest actions are used after refresh.
- Refreshing the same profile retains the selected save and current workspace.
- Older local inventory responses cannot replace newer results.
- Basic function notes remain, such as Function = Tree Refresh.

INCLUDED TREE CLEANUP
- Collapsed branches stay remembered while user filters hide/show them.
- Branch memory is bounded and clears for a different console/profile.
- Hidden Classic save tables are skipped in tree mode and built from current
  data on return to Classic. Other-content tables remain available.
- Mascots that fail browser decoding fall back once to the bundled mascot.
- If the fallback also fails, the broken image hides with a sidebar warning.
- Escape and menu actions restore focus to the opening row when appropriate.
- Outside clicks, refresh and removed rows do not steal keyboard focus.
- Function notes remain basic, such as Function = Menu Focus.
- All previous changes and external skin formats are included.

VALIDATION
The full Node 22 suite passed 1214 tests with 1 skipped and no failures.
The Python 3.12 suite passed all 321 tests using requirements.txt dependencies.
Windows network scripts are also parsed and exercised through
PowerShell with mocked adapter, profile and registry operations. Electron UI
checks use mocked Windows actions. Actual Windows UAC/network changes and
live PS5 operation still need testing. The bundled Python runtime is unchanged.
The local worker was cross-built twice with the recorded SDK/compiler and
produced identical binaries. Its 53 native checks cover PS4 dispatch, account
bytes, pairing, output publication, cleanup and shutdown. Console-manifest
transfer helpers are exercised with
real temporary files, SQLite databases and mocked transfer channels.
The v0.4.20 source passed 125 native Electron checks in Classic, Chill Onion
and the external EBT MOD, including live folder refresh, session-end clearing,
worker-mode controls, downloaded-account offers, multi-title uploads and live
large-file byte counts, speed, time estimates, stalls and cancellation.
SFO-derived account IDs match canonical saved names and hover IDs in each
layout. Existing saved account IDs remain unchanged, including old entries.
Game-row totals match their visible child files, update after refresh and
retain the advertised remote size while file details are unavailable.
LocalFolder user filtering, system groups and source-safe normal actions are
checked alongside PS4 platform retention and unowned-upload restrictions.
Real ZIP, filesystem and HTTP-fixture tests cover optional sdimg_ names,
multi-CUSA decrypt/edit/encrypt, image/key publication and rollback.
Merge tests verify replacement of matching files while preserving other
files and timestamps, including rollback and changes during publication.
Local IPC, real ZIP and TCP-fixture tests verify PS4 decrypt/edit/encrypt,
resign, current-account batches and no online-worker fallback.
Packaged startup was also checked
with real Python folder inventory, worker preferences and saved downloaded
accounts across app restarts.

CONTENTS
The Windows ZIP includes the official v0.4.20 runtime with the updated app.asar,
Python helpers and rebuilt local worker.
The Resources ZIP contains resources/app.asar and all thirteen required Python
helpers, the demo SQLite template, plus the local worker ELF, documentation,
license and build metadata.
The source ZIP contains the complete project, tests and optional theme examples.
EBT remains an external MOD and is not installed into the Windows package.
Existing Skins folders can be retained separately.

MASCOT LOADING FIX (v0.3.3)
Mascots remain invisible until their image load event. The reserved image
space prevents name/alt-text flashes and layout jumps, including fallback
loading. Unchanged loaded mascots stay visible on reload.
The mascot code matches the full-resources build from before the size cleanup.

CI DEPENDENCIES
The identity-check workflow installs locked development dependencies before
testing. This includes jsdom for the skin and tree tests. Install scripts
are skipped in that test job because the Electron binary is not needed.

WINDOWS DATABASE CLEANUP
SQLite readers and test fixtures close their connections explicitly, including
query failures. This releases database files before temporary-folder cleanup.
POSIX privilege tests run only on POSIX; Windows pairing behavior has a separate
test. All languages, plain title lists and original artwork are retained.

EXTERNAL UI THEMES
Version 1 colour-and-mascot skins work without changes or extra theme files.
Version 2 adds optional layout.html, theme.css, console.html and branding assets. All files
stay in %root%/Skins/<theme-name>. Use Open/Reload beside the Skin selector.
No rebuild is needed after installing or editing a theme.

Layouts place the current app components using nine empty data-ui-slot
placeholders: brand, navigation, users, skins, footer, status, connection,
pages and log. Core controls, listeners, accounts, file trees, editor windows,
network settings and save operations are reused. Layout themes can rearrange
these components and change CSS. They do not load custom JavaScript.

Buttons and drop targets call shared app actions through data-ui-action.
The optional Encrypt / Decrypt page uses the current save workflows. It is
available in version 2 themes; the normal sidebar behavior stays unchanged.
Missing or invalid layout assets show a warning and use the default layout.
Switching themes restores the original controls and removes the old stylesheet.
Images and fonts load only from the selected theme folder through garlic-skin.

See examples/ebt and examples/layout-theme-template in the source package for
complete manifests, layouts, CSS and short instructions. Simple colour skins
need no updates when this support is installed. Core component improvements
carry through to layout themes. Future changes to component names or new
layout sections may require an advanced theme to be updated.

EBT BLACK-AND-GOLD DASHBOARD
The EBT theme follows the supplied black-and-gold design, including its
original logo, radar panel, pairing status, Quick Actions and activity area.
It uses the current discovery table with JB/OFW choices and network controls.
Quick Actions call the normal Download, Upload and Local files screens.
The radar is decorative. Pairing, connection status and activity use live data.
EBT remains an optional external example in the source package. It is not
included in the Console Manifest Resources or Windows packages.

Advanced themes can optionally set pages.console to a separate HTML file.
Keep console-discovery and console-pairing slots once each in that file.
console-heading is optional. Original page controls and headings restore when
the theme changes, including their values, listeners and current status.
Colour-and-mascot skins still need no changes.

MOD SKIN GROUP
The sidebar Skin selector lists design-changing skins under --MOD--.
The heading is not selectable. Normal colour/mascot skins stay in the regular
list, with Garlic Classic first. Both lists sort by display name.
Version 2 skins with layout HTML, custom CSS or page templates are identified
automatically. Their folder and saved selection IDs do not change.
A missing or invalid MOD asset keeps its entry in that group and reports the
usual fallback warning. Colour/mascot-only skins need no extra fields.

MOD CLEANUP
Unchanged healthy layouts and branding stay in place during Reload, preserving
scroll and avoiding extra artwork loads. Edited assets are rechecked; failed
assets can be retried with Reload. Mascot requests avoid layout asset scans.
Theme folder scans stop at 4,096 entries or 16 folder levels. Invalid templates
cannot reuse the app-generated stylesheet ID. Function notes remain short.

WINDOWS NETWORK ACTIONS
On Locate PS5, select the source or receiving PS5 and choose Check network.
Click Public or Private in the returned status to switch that actual Windows
network profile. The prompt names the adapter and target category. Windows
administrator approval is requested only when a change is needed. Domain and
unknown profiles cannot be changed here. The helper rechecks the route,
adapter identity and network profile before applying the change.

Adapter settings opens the native Windows Network Connections panel through
Control Panel. The user opens the named adapter's Properties and checks IPv6.
The launcher returns when Windows starts the process. It does not wait for
the user to close the window or report a false failure after 15 seconds.
Garlic does not enable bindings or write IPv6 registry settings. A system-wide
IPv6 disable is reported separately because its adapter checkbox cannot fix it.
Read-only adapter checks use readable PowerShell commands. Existing optional
Public/Private changes still request Windows administrator approval.
Opening adapter settings and changing profiles are blocked during active work.
All network controls stay beside the selected console on Locate PS5.

AUTOMATIC CHANNEL SELECTION
The old Use IPv6 channel checkbox is removed. Older saved preferences migrate
to automatic selection. The PC IPv6 interface input remains in Advanced
connection settings and retains its entered value. Before each PS5-to-PC session, the backend checks the
adapter routed to that PS5, its active state, Windows IPv6 policy, and whether
its link-local IPv6 address can bind locally. It selects IPv6 when available
and otherwise selects IPv4. IPv6 on an unrelated adapter does not affect it.
The Locate PS5 status is informative; transfer startup performs a fresh check.
PC-to-PS5 keeps upstream hardware negotiation. Hardware type 3 requires IPv6
data and cannot fall back to IPv4 if IPv6 is unavailable.

UPDATE POPUP AND DOWNLOAD LATER
A confirmed newer stable GitHub release opens an Update Available dialog.
Active transfers, decrypted save workspaces, network changes and open dialogs
finish before it appears. Pending account-name edits are saved first; invalid
names can be corrected before the popup appears.
The two choices are Download update and Download Later. Download opens the
matching official file. Download Later closes the popup and keeps automatic
reminders quiet for the rest of that app session, including language/page
reloads. A full app restart can remind again. Check for updates in Settings
can still open the popup intentionally. No preference is permanently saved.
Release notes from the same GitHub release are shown in a scrollable region.
Notes are displayed as text. Missing notes use a clear fallback message.
Offline/failed update checks and current versions do not block the app.

SYSTEM-MATCHED DOWNLOAD
The updater compares the current version with GitHub's latest stable release
and identifies the operating system and processor architecture. The popup
shows a matching official installer or portable package when one is available.
Windows uses the matching installer, macOS uses a matching or universal DMG,
and Linux prefers the matching AppImage. Sidecar files are ignored. If the
release has no clear matching package, the app opens its official release
page for manual selection. Downloads are not executed or installed by the app.

SKILLERCMP v0.4.20 BASE
The original CMP source used SkillerCMP main
5e9b61a6fff60efcc52ca72a82d821ad6abbb402. This package rebases those additions
onto SkillerCMP main 44126f8eb4167804335894c8558e6e6302daed0f.
Upstream proxy settings and proxied update checks are preserved, alongside
its PPR wait, PS4 sealed-key, save, export and Japanese registry-transfer
fixes and the newer queue updates. Existing network actions, update popup
and cleanup changes are retained; the local-save UI changes are applied
on top of this fork revision.

CONSOLE DISCOVERY CACHE
Console discovery still returns found consoles when Windows blocks saving
console-names.json. The activity log explains that names could not be saved.
Temporary rename locks are retried four times with 350 ms total waiting.
Unchanged names are not rewritten. Updates use separate temporary files,
serialize within this app, and preserve the previous cache on failure.
Unreadable or malformed cache files are retained for recovery.
The cache fix does not change antivirus settings.
