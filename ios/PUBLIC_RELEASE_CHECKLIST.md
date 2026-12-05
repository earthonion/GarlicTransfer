# Public alpha release checklist

This source snapshot is proposed for upstream review. Historical private development data and builds must not be copied into the public project.

## Public source gate

- [x] Clean source-only migration to a new repository, without the old development commit history, tags or releases.
- [x] Remove obsolete databases and block database and credential files from the build source and IPA.
- [x] Review current text files using targeted credential and personal-data pattern checks.
- [x] Inspect bundled image metadata, font attribution and embedded ZIP test fixtures.
- [x] Replace realistic account and job identifier examples with explicitly synthetic values.
- [x] Preserve the GPL-3.0 license, upstream source attribution and third-party notices.
- [x] Exclude bundled game cover artwork files and third-party EBT logo artwork from default builds.
- [ ] Review rights for the game-cover URL index and runtime artwork requests before official upstream distribution. The upstream CI defaults to excluding the index.
- [x] Use pinned GitHub Actions, minimal job permissions and opt-in alpha release publication.
- [ ] Verify that all public commit author and committer identities are intentional. Review the history of replaced examples and sanitize any private identifiers before making the repository public.
- [ ] Run a dedicated secret scanner against the full reachable history as an additional check. Pattern screening is not a guarantee that no secrets exist.
- [ ] Confirm remaining branding permissions with the upstream maintainer.
- [ ] Review repository settings, private vulnerability reporting, branch protection and repository secrets. Do not expose the private development archive.

## Binary release gate

- [x] Successful Swift core tests and unsigned iOS build in the standalone source repository.
- [ ] Verify the adapted upstream CI workflow.
- [ ] Test clean installation, data-preserving upgrades, pairing, downloads, decrypt, encrypt, resign, supported uploads, destination selection, group deletion, interrupted queue recovery and actual supporter status using disposable backups.
- [ ] Verify that transferred saves work in-game. Local JB Worker, ReRegion and LiveContainer remain experimental or require additional testing.
- [ ] Verify anonymous public update checks, IPA checksum validation and signer handoffs.
- [ ] Publish the tested unsigned alpha IPA and SHA-256 checksum from the reviewed source commit.

The upstream CI builds unsigned IPA artifacts only. Publishing remains in the standalone iOS repository until maintainers approve an official release process.

Source publication and a verified binary release are separate milestones. Current code is alpha and has not completed hardware testing.
