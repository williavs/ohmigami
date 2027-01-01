// Three ready drawings to open and redraw — our own shapes and proportions:
// 1. Rocket (spun 8-rib brass rocket with flared fins)
// 2. Airplane (recognisable brass monoplane: canopy fuselage, tapered wings, tailplane, fin, spinning 2-blade propeller)
// 3. Light cube (two islands, zero extra wires needed, real 38 mm LED filament sticks)
import { DEFAULT_WIRE_DIAMETER_MM, FORMAT_VERSION, type DrawDocument } from './format.ts';

export type PresetKey = 'rocket' | 'airplane' | 'light-cube';

export type PresetEntry = {
  key: PresetKey;
  label: string;
  description: string;
  make: () => DrawDocument;
};

/** Rocket: one spun profile with tapered nose cone, waist hull, and flared landing fins standing on the wood. */
export function makeRocketPreset(): DrawDocument {
  return {
    version: FORMAT_VERSION,
    name: 'Rocket',
    wireDiameterMm: DEFAULT_WIRE_DIAMETER_MM,
    pieces: [
      {
        id: 'rocket-hull',
        name: 'Rocket hull',
        paths: [
          {
            id: 'hull-outline',
            kind: 'wire',
            closed: false,
            points: [
              [10, 120],
              [22, 92],
              [26, 70],
              [26, 28],
              [38, 0],
              [24, 0],
              [24, 18],
            ],
          },
          {
            id: 'hull-collar',
            kind: 'wire',
            closed: false,
            points: [
              [26, 70],
              [10, 70],
            ],
          },
        ],
        raise: { mode: 'spin', sides: 8, axisX: 10 },
        pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
        turns: { enabled: false, rpm: 24, axis: 'vertical' },
      },
    ],
    braces: [],
  };
}

/**
 * Airplane: pure gleaming brass monoplane with a raised cockpit canopy, sleek tapered fuselage,
 * front landing gear and tail skid, wide tapered main wings with V-struts, horizontal tailplane,
 * swept vertical tail fin, and a balanced 2-blade spinning brass propeller.
 */
export function makeAirplanePreset(): DrawDocument {
  return {
    version: FORMAT_VERSION,
    name: 'Airplane',
    wireDiameterMm: DEFAULT_WIRE_DIAMETER_MM,
    pieces: [
      {
        id: 'plane-body',
        name: 'Body',
        paths: [
          {
            id: 'fuselage-outline',
            kind: 'wire',
            closed: true,
            points: [
              [0, 34],
              [20, 37],
              [28, 46],
              [44, 46],
              [54, 37],
              [104, 31],
              [104, 23],
              [54, 20],
              [20, 18],
              [0, 22],
            ],
          },
          {
            id: 'fuselage-bay-1',
            kind: 'wire',
            closed: false,
            points: [
              [20, 37],
              [20, 18],
            ],
          },
          {
            id: 'fuselage-diag-1',
            kind: 'wire',
            closed: false,
            points: [
              [20, 37],
              [54, 20],
            ],
          },
          {
            id: 'fuselage-bay-2',
            kind: 'wire',
            closed: false,
            points: [
              [54, 37],
              [54, 20],
            ],
          },
          {
            id: 'fuselage-diag-2',
            kind: 'wire',
            closed: false,
            points: [
              [54, 37],
              [104, 23],
            ],
          },
          {
            id: 'landing-front',
            kind: 'wire',
            closed: false,
            points: [
              [12, 19.6],
              [18, 0],
              [34, 18.8],
            ],
          },
          {
            id: 'landing-rear',
            kind: 'wire',
            closed: false,
            points: [
              [78, 21.4],
              [92, 0],
              [104, 23],
            ],
          },
        ],
        raise: { mode: 'double', depthMm: 16, taper: 0.3 },
        pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
      {
        id: 'plane-wings',
        name: 'Wings',
        paths: [
          {
            id: 'wing-outline',
            kind: 'wire',
            closed: true,
            points: [
              [0, 6],
              [18, 2],
              [52, 0],
              [84, 0],
              [118, 2],
              [136, 6],
              [136, 16],
              [118, 20],
              [84, 24],
              [52, 24],
              [18, 20],
              [0, 16],
            ],
          },
          {
            id: 'wing-rib-left',
            kind: 'wire',
            closed: false,
            points: [
              [24, 1.8],
              [24, 20.6],
            ],
          },
          {
            id: 'wing-rib-center-l',
            kind: 'wire',
            closed: false,
            points: [
              [61, 0],
              [61, 24],
            ],
          },
          {
            id: 'wing-rib-center-r',
            kind: 'wire',
            closed: false,
            points: [
              [75, 0],
              [75, 24],
            ],
          },
          {
            id: 'wing-rib-right',
            kind: 'wire',
            closed: false,
            points: [
              [112, 1.8],
              [112, 20.6],
            ],
          },
          {
            id: 'wing-spar',
            kind: 'wire',
            closed: false,
            points: [
              [24, 11],
              [112, 11],
            ],
          },
        ],
        raise: { mode: 'flat' },
        // Laid flat across Y with leading edge forward (-X) seated right atop the fuselage spine.
        pose: { pos: [-32, 0, 38.5], rot: [0, 90, 90] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
      {
        id: 'plane-struts',
        name: 'Wing struts',
        paths: [
          {
            id: 'strut-v',
            kind: 'wire',
            closed: false,
            points: [
              [0, 20.5],
              [37, 0],
              [51, 0],
              [88, 20.5],
            ],
          },
        ],
        raise: { mode: 'flat' },
        pose: { pos: [-20, 0, 18], rot: [0, 0, 90] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
      {
        id: 'plane-tailplane',
        name: 'Tail wings',
        paths: [
          {
            id: 'tailplane-outline',
            kind: 'wire',
            closed: true,
            points: [
              [0, 5],
              [16, 0],
              [32, 0],
              [48, 5],
              [48, 13],
              [32, 15],
              [16, 15],
              [0, 13],
            ],
          },
          {
            id: 'tailplane-rib-l',
            kind: 'wire',
            closed: false,
            points: [
              [16, 0],
              [16, 15],
            ],
          },
          {
            id: 'tailplane-rib-r',
            kind: 'wire',
            closed: false,
            points: [
              [32, 0],
              [32, 15],
            ],
          },
        ],
        raise: { mode: 'flat' },
        pose: { pos: [36, 0, 30], rot: [0, 90, 90] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
      {
        id: 'plane-tail',
        name: 'Tail fin',
        paths: [
          {
            id: 'tail-fin',
            kind: 'wire',
            closed: true,
            points: [
              [0, 0],
              [10, 20],
              [18, 20],
              [18, 0],
            ],
          },
        ],
        raise: { mode: 'flat' },
        pose: { pos: [42, 0, 31.2], rot: [0, 0, 0] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
      {
        id: 'plane-propeller',
        name: 'Propeller',
        paths: [
          {
            id: 'prop-blades',
            kind: 'wire',
            closed: true,
            points: [
              [2, 38],
              [8, 38],
              [9, 25],
              [7, 19],
              [9, 13],
              [8, 0],
              [2, 0],
              [1, 13],
              [3, 19],
              [1, 25],
            ],
          },
          {
            id: 'prop-spine',
            kind: 'wire',
            closed: false,
            points: [
              [5, 0],
              [5, 38],
            ],
          },
        ],
        raise: { mode: 'flat' },
        // Centered ahead of the nose cowling (x = -52) at x = -60, radius 19 clears the wood by 9 mm.
        pose: { pos: [-60, 0, 9], rot: [0, 0, 90] },
        turns: { enabled: true, rpm: 42, axis: 'normal' },
      },
    ],
    braces: [],
  };
}

/**
 * Light cube: one square drawn with brass top & bottom and 38 mm light-stick uprights, raised as Double (38 mm).
 * Taking out the 4 light uprights leaves exactly 2 brass islands (bottom square = ground, top square = plus): 0 extra wires!
 */
export function makeLightCubePreset(): DrawDocument {
  return {
    version: FORMAT_VERSION,
    name: 'Light cube',
    wireDiameterMm: DEFAULT_WIRE_DIAMETER_MM,
    pieces: [
      {
        id: 'cube-frame',
        name: 'Cube',
        paths: [
          {
            id: 'cube-bottom',
            kind: 'wire',
            closed: false,
            points: [
              [10, 0],
              [48, 0],
            ],
          },
          {
            id: 'cube-top',
            kind: 'wire',
            closed: false,
            points: [
              [10, 38],
              [48, 38],
            ],
          },
          {
            id: 'cube-left-light',
            kind: 'light',
            closed: false,
            stickLengthMm: 38,
            points: [
              [10, 0],
              [10, 38],
            ],
          },
          {
            id: 'cube-right-light',
            kind: 'light',
            closed: false,
            stickLengthMm: 38,
            points: [
              [48, 0],
              [48, 38],
            ],
          },
        ],
        raise: { mode: 'double', depthMm: 38 },
        pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
        turns: { enabled: false, rpm: 20, axis: 'vertical' },
      },
    ],
    braces: [],
  };
}

export const PRESETS: readonly PresetEntry[] = [
  { key: 'rocket', label: 'Rocket', description: 'Spun brass rocket with flared fins', make: makeRocketPreset },
  { key: 'airplane', label: 'Airplane', description: 'Brass monoplane with spinning propeller', make: makeAirplanePreset },
  { key: 'light-cube', label: 'Light cube', description: 'Two brass islands lit by 38 mm sticks', make: makeLightCubePreset },
];

export function makePreset(key: PresetKey): DrawDocument {
  const entry = PRESETS.find(item => item.key === key) ?? PRESETS[0];
  return entry.make();
}
