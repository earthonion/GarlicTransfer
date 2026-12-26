# Security Policy

## Reporting a vulnerability

Please report security issues privately. Use GitHub's private vulnerability reporting feature if it is enabled, or contact the maintainer privately before posting any details in public.

Do not include real account IDs, keys, tokens, console catalogues, save archives or unredacted logs in public reports.

## Installing updates

Unsigned alpha builds must be independently trusted and signed before installation. Download them only from the maintainer's intended release repository.

The app's local download checks the GitHub asset SHA-256 and validates the IPA layout. Direct signer handoffs rely on the receiving app's download and import checks. Avoid unknown signing tools.

## Protecting your saves and console

Keep independent backups before any write or ReRegion operation. Do not automatically repeat interrupted writes. Use a trusted local network and only consoles you own or are authorized to access.

When reporting a transfer failure, remove personal console information and other sensitive details.

## Privacy and deletion requests

For questions about the iOS client, contact the maintainer through the project repository and request a private channel without including sensitive details. For data held by an external service, contact that service directly.

Private vulnerability reporting or another private contact route must be confirmed before final release. You should never be required to post personal information publicly.

## Release security

Releases are built by the repository's own workflow and signed ad hoc: no signing key is stored in the project. GitHub gives the SHA-256 of each file, which the app checks before an update.
