# Third-party notices

- GarlicTransfer by earthonion and contributors: GPL-3.0, [upstream source](https://github.com/earthonion/GarlicTransfer). Native implementation adapted from upstream documented protocol/API formats. The original icon is byte-identical to the [upstream icon](https://github.com/earthonion/GarlicTransfer/blob/dad7aa1d01efaa408ffa85910e44985a1c5a0b11/electron/icon.png) at the pinned GPL-3.0 source revision. Confirm branding use with the upstream maintainer before distributing the app as an official project release.
- Bundled local PS5 helper: pinned at [dad7aa1d01efaa408ffa85910e44985a1c5a0b11](https://github.com/earthonion/GarlicTransfer/tree/dad7aa1d01efaa408ffa85910e44985a1c5a0b11/poc/local_worker). CI verifies its ELF SHA-256 and includes the upstream license and source notice. Ensure complete corresponding source and build instructions remain available alongside public binary distribution.
- PS5 title names: derived from [PlayStation-Titles](https://github.com/andshrew/PlayStation-Titles). Bundled MIT notice in App/Resources/PlayStation-Titles-LICENSE.txt.
- Rajdhani fonts: SIL Open Font License, App/Resources/OFL-Rajdhani.txt.
- Optional game-cover URL index: pinned SharpEmu site metadata [source](https://github.com/sharpemu/sharpemu-site/tree/11a5671ee8fff5d3ab2b509796528f6c1bcfd393), MIT site code. Game cover art belongs to the respective rights holders and is not licensed by the software's GPL. The upstream validation build excludes the URL index unless ENABLE_GAME_COVER_INDEX=true. Standalone builds may include the URL index, not artwork files. Thumbnails can be disabled in the app. Rights review remains outstanding for official upstream distribution.
- EBT community skin layout is a native interpretation of the example palette. Third-party logo art is not bundled in the public-preparation source. The layout uses a system symbol.

Sony, PlayStation and PS5 are trademarks of their respective owners. This is an unofficial project.
