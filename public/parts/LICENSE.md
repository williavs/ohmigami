# Licences for `public/parts/`

`index.json` and the 19 `.bin` meshes in this folder are core circuit parts sourced from three openly
licensed libraries plus six original procedural stand-ins awaiting STEP replacements. Each part in
`index.json` carries its own `credit` and `source` fields. As a redistributed, adapted collection that
includes CC BY-SA 4.0 KiCad parts, this folder is distributed under **Creative Commons
Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**:
https://creativecommons.org/licenses/by-sa/4.0/legalcode

This applies to the files in this folder, not to the rest of the app's code. Keep this file next to them,
and keep the `credit` and `source` fields in `index.json`. Full third-party licence texts and notices are
kept in `../THIRD-PARTY-LICENSES.txt`.

## 1. KiCad Official 3D Models (7 parts)
- Source: https://gitlab.com/kicad/libraries/kicad-packages3D (`kicad-packages3D` and release `10.0.9`)
- Copyright: the KiCad Library contributors
- Licence: CC BY-SA 4.0 with the KiCad design exception (https://kicad.org/libraries/license):

  > To the extent that the creation of electronic designs that use 'Licensed Material' can be considered to be
  > 'Adapted Material', then the copyright holder waives article 3 of the license with respect to these designs and
  > any generated files which use data provided as part of the 'Licensed Material'.

  A sculpture designed with these parts falls under that exception. Passing on this library as a collection does
  not: that stays under CC BY-SA 4.0 with attribution.
- Parts (7): `resistor`, `led`, `ecap`, `npn`, `ne555`, `pico`, `cell18650`.
- Changes made: each STEP was turned into a coarser triangle mesh with face colours kept, re-centred on its
  pins, and measured for pin ends, lead paths, and lead thickness.

## 2. Adafruit CAD Parts (5 parts)
- Source: https://github.com/adafruit/Adafruit_CAD_Parts (commit `0be074c1c4855bdb660f1d18809d5897756d6f3c`)
- Copyright: Adafruit Industries
- Licence: MIT License (permission notice in `../THIRD-PARTY-LICENSES.txt`)
- Parts (5): `st7789`, `inmp441`, `charger`, `tft28`, `esp32c3supermini`.
- Changes made: tessellated to `.bin` meshes with face colours kept and re-centred on measured pin positions.

## 3. marbastlib (1 part)
- Source: https://github.com/ebastler/marbastlib (commit `6b0a9a73f579e377816d60b58eac2b3252de7868`)
  - Model: `3dmodels/ROT_EC11E.step`
- Copyright: ebastler
- Licence: CERN Open Hardware Licence Version 2 - Permissive (`CERN-OHL-P 2.0`):
  https://ohwr.org/cern_ohl_p_v2.txt (see `../THIRD-PARTY-LICENSES.txt`)
- Part (1): `ky040`.
- Changes made: tessellated to `.bin` with face colours kept and re-centred on measured leg tips.

## 4. Original procedural stand-ins (6 parts)
- Parts (6): `cerc`, `diode`, `pot`, `button`, `speaker`, `power`.
- Original procedural geometry included as stand-ins awaiting real STEP models (licensed under GPL-3.0-or-later; see repository `LICENSE`).

The models are provided without warranty of any kind.
