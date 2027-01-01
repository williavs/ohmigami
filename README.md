# Ohmigami

A browser tool for designing bent-wire brass circuit sculptures. Drag real 3D electronic parts around, watch the soldered brass wire routes re-form live, check for shorts and collisions, and print 1:1 bend and solder sheets.

Live app: https://williavs.github.io/ohmigami/

Sister tools: [Shellsmith](https://williavs.github.io/shellsmith/) (printed cases) and [Tackjoint](https://williavs.github.io/tackjoint/) (perfboards). [Feedback](https://github.com/williavs/ohmigami/issues/new?labels=feedback)

![Brass ferris wheel with a motor, a battery and a lit seat on every arm, drawn by Ohmigami](public/gallery/ferris-wheel-3d.png)

## Safety

**Battery warning:** Do not build bare lithium-ion (18650) or high-current battery circuits without cell protection, current limiting, and bench testing. Shorting an unprotected lithium cell can start a fire. Check every resistor value, polarity, and supply limit yourself before applying power.

## Run, build, and test

Requires Node.js 24+ and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm dev                         # local dev server
pnpm build                       # type-check (tsc --noEmit) and vite build
pnpm test                        # core checks (HUD, safety, power, Tackjoint, draw, lib, strength)
```

More checks:

```sh
node test/guide.ts               # 1:1 print guide layout checks
node tools/make-release.mjs dist-pages   # pruned static build for /ohmigami/ + leak scan
node tools/test-release.mjs      # builds release and tests /ohmigami/ in headless Chrome
bash tools/check-all.sh          # full sequential test suite, build, and browser hammer
```

## Where the code lives

- `index.html`, `draw.html`, `guide.html` — main studio, Paper to Brass drawing page, and 1:1 print guide
- `src/engine/` — 3D wire router, crossing resolver, collision and standing checks
- `src/checks/` — electrical danger, power budget, and wire-frame strength estimates
- `src/wiring/`, `src/generate/`, `src/make/` — part classification, auto-wiring, and circuit generator
- `src/kinetic/` — moving sculpture geometry and drive models
- `src/draw/`, `src/guide/`, `src/hud/` — Paper to Brass, 1:1 print sheets, and interface
- `public/` — 3D part meshes (`parts/`, `lib/`), thumbnails, gallery renders, ready circuits, local font, and third-party licence files
- `test/` — unit and regression tests, with their circuits in `test/circuits/` and `test/specs/`
- `tools/` — release builder (`make-release.mjs`), subfolder browser test (`test-release.mjs`), page hammer (`hammer.mjs`), and asset scripts

## Licence and credits

Ohmigami source code, circuit layouts, gallery renders, and original procedural stand-in parts are licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [`LICENSE`](LICENSE).

Third-party libraries, font, and 3D part models keep their own licences (full notices and texts in [`public/THIRD-PARTY-LICENSES.txt`](public/THIRD-PARTY-LICENSES.txt)):

- **three.js** (v0.187.0) — MIT License
- **Perfwright** (`src/wiring/perfwright/`) — Apache License 2.0 (includes `NOTICE` attributing https://github.com/medinstech/perfboard-studio, Apache-2.0)
- **Tackjoint** search synonyms and pin-label rules (`src/wiring/synonyms.ts`, `src/wiring/tables.ts`) — GPL-3.0-or-later
- **3D parts libraries** (`public/lib/` and `public/parts/`) — separate asset collections distributed under **CC BY-SA 4.0** (see [`public/lib/LICENSE.md`](public/lib/LICENSE.md) and [`public/parts/LICENSE.md`](public/parts/LICENSE.md)), built from KiCad Official 3D Models & Footprints (CC BY-SA 4.0 with the KiCad design exception), Adafruit_CAD_Parts (MIT), marbastlib (CERN-OHL-P 2.0), SparkFun KiCad Libraries (CC BY 4.0), and original procedural stand-ins
- **Atkinson Hyperlegible Next** font (`public/fonts/`) — SIL Open Font License 1.1 (see [`public/fonts/LICENSE.txt`](public/fonts/LICENSE.txt))
