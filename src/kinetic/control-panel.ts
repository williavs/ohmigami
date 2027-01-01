// Shared motor control panel builder for direct geared-motor sculptures:
// - 'speed-board' (default, replacing the 10-part 555 circuit): 1803BK PWM speed controller board
//   (pwm-speed-board-1803bk, rev 2, 32x32 mm, built-in power switch + knob + flyback) + USB-C 5V + 10/22 ohm 2W limiter
// - 'pico-knob': Raspberry Pi Pico (LED/sweep logic) + 1803BK speed board + USB-C 5V + current limiter
// - 'switch': SPDT slide switch + current limiter + 1N4007 flyback
// Motor supply and return runs are always marked insulated (sleeved), never on bare brass.
import type { Spec, SpecLibraryMark, SpecNet, SpecPart, V3 } from '../types.ts';
import { BALLAST_RESISTOR_2W, GEARED_LIMIT_RESISTOR_2W } from './drive.ts';
import { buildCellCradle, buildSpeedBoardStand, FLOOR_Z_MM, pt3, r3 } from './geometry.ts';
import { SPEED_BOARD_1803BK } from './motors.ts';
import type { KineticControlMode, KineticPowerSource, KineticWireGroup } from './types.ts';

const OWN_PART_TYPES = new Set([
  'resistor',
  'led',
  'pico',
  'ne555',
  'diode',
  'cerc',
  'ecap',
  'npn',
  'pot',
  'button',
  'speaker',
  'power',
]);

export function kineticPart(
  id: string,
  type: string,
  pos: V3,
  rot: V3,
  label: string,
): SpecPart {
  return OWN_PART_TYPES.has(type)
    ? { id, type, pos, rot, label }
    : { id, type, pos, rot, label, part_source: 'library' };
}

export function makeKineticLibraryMark(parts: SpecPart[]): SpecLibraryMark | undefined {
  const used = [...new Set(parts.filter(p => p.part_source === 'library').map(p => p.type))].sort();
  if (!used.length) return undefined;
  return {
    format: 'wire-studio-library-v1',
    note: 'Uses verified real-STEP parts from public/lib/index.json.',
    parts: used,
  };
}

export type ControlPanelInput = {
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  centerX: number;
  panelY: number;
  motorPartId?: string;
  motorPinNames?: [string, string];
  knobLabel?: string;
  /** Optional override for the series motor current-limiting resistor (default 10 ohm 2 W for N20 geared motor). */
  ballastOhms?: number;
  ballastLabel?: string;
  /** Pins to connect to the switched sleeved rail (e.g. LED branch resistor Pin 0s). */
  extraSwitchedPlusPins: [string, string][];
  /** Pins to connect to ground (e.g. LED cathodes). */
  extraGroundPins: [string, string][];
};

export type ControlPanelResult = {
  parts: SpecPart[];
  nets: SpecNet[];
  switchPartId?: string;
  speedKnobPartId?: string;
};

/**
 * Places the default visible 18650 cell (holder or hot-glued tabbed protected cell) + 500 mA fast TR5 fuse +
 * slide switch in the sleeved plus wire — or USB-C 5 V when `powerSource === 'usb-5v'` — alongside the
 * 1803BK speed board ('speed-board' default), Pico + 1803BK ('pico-knob', Pico fed via VSYS 1.8-5.5 V), or slide switch ('switch').
 */
export function buildMotorControlPanel(input: ControlPanelInput): ControlPanelResult {
  const cx = input.centerX;
  const py = input.panelY;
  const powerSource: KineticPowerSource = input.powerSource ?? 'cell-18650';
  const motorId = input.motorPartId ?? 'm1';
  const [motorPin1, motorPin2] = input.motorPinNames ?? ['tab_a', 'tab_b'];
  const knobLabel = input.knobLabel ?? '1803BK motor speed board (knob + switch)';
  const ballastOhms = input.ballastOhms ?? GEARED_LIMIT_RESISTOR_2W.resistanceOhms;
  const ballastLabel = input.ballastLabel ?? `${ballastOhms} ohm 2W motor current limit`;

  // Default own tabbed 18650 cell (18.3 x 65 mm / 81 mm over tabs) lying flat on the wood in a small brass cradle
  // (axis 9.15 mm above wood -> z = -12 + 9.15 = -2.85), placed to the LEFT of the 1803BK speed board so the front knob
  // is 100% open and reachable by a finger from outside! Fast TR5 fuse sits right beside the + tab.
  const cellZ = r3(FLOOR_Z_MM + 9.15); // -2.85 mm (cell rests tangent on wood at z = -12)
  const cellParts = (cellX = r3(cx - 48), cellY = r3(py - 4), fuseX = r3(cx - 2), swX = r3(cx - 2)): SpecPart[] => [
    kineticPart(
      'bat1',
      'cell18650-tabs',
      [cellX, cellY, cellZ],
      [0, 0, 360],
      '18650 cell with factory solder tabs (3.7 V, 2500 mAh, 43.8-46 g)',
    ),
    kineticPart('fuse_cell', 'kc-fuseholder-tr5-littel', [fuseX, r3(py + 10), -2], [0, 0, 360], 'Fast 500 mA TR5 fuse at + tab'),
    kineticPart('sw_pwr', 'sf-sw-slide-spdt', [swX, r3(py - 12), 0], [0, 0, 90], 'Power slide switch'),
  ];

  if (input.controlMode === 'switch') {
    if (powerSource === 'cell-18650') {
      const parts: SpecPart[] = [
        ...cellParts(r3(cx - 50), r3(py - 4), r3(cx - 1), r3(cx + 14)),
        kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [r3(cx + 36), r3(py + 6), 0], [0, 0, 360], ballastLabel),
        kineticPart('d_fly', 'kc-d-do-41-sod81-p10-16m', [r3(cx + 36), r3(py - 12), 0], [0, 0, 360], '1N4007 flyback diode'),
      ];
      const nets: SpecNet[] = [
        { name: 'vbat_raw', insulated: true, pins: [['bat1', '+'], ['fuse_cell', '1']] },
        { name: 'vbat_fused', insulated: true, pins: [['fuse_cell', '2'], ['sw_pwr', '1']] },
        {
          name: 'vbus_in',
          insulated: true,
          pins: [['sw_pwr', '2'], ['r_lim', '1'], ...input.extraSwitchedPlusPins],
        },
        { name: 'v_motor', insulated: true, pins: [['r_lim', '2'], [motorId, motorPin1], ['d_fly', 'K']] },
        {
          name: 'gnd',
          pins: [['bat1', '-'], [motorId, motorPin2], ['d_fly', 'A'], ...input.extraGroundPins],
        },
      ];
      return { parts, nets, switchPartId: 'sw_pwr' };
    }
    const parts: SpecPart[] = [
      kineticPart('usb1', 'af-4090-usbc-breakout', [r3(cx - 42), py, 0], [0, 0, 360], 'USB-C 5V in'),
      kineticPart('sw1', 'sf-sw-slide-spdt', [r3(cx - 18), r3(py - 4), 0], [0, 0, 90], 'Power slide switch'),
      kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [r3(cx + 8), py, 4], [0, 0, 360], ballastLabel),
      kineticPart('d_fly', 'kc-d-do-41-sod81-p10-16m', [r3(cx + 34), py, 2], [0, 0, 360], '1N4007 flyback diode'),
    ];
    const nets: SpecNet[] = [
      { name: 'vbus_in', insulated: true, pins: [['usb1', 'VBUS'], ['sw1', '1']] },
      {
        name: 'v5_sw',
        insulated: true,
        pins: [['sw1', '2'], ['r_lim', '1'], ...input.extraSwitchedPlusPins],
      },
      { name: 'v_motor', insulated: true, pins: [['r_lim', '2'], [motorId, motorPin1], ['d_fly', 'K']] },
      { name: 'm_ret', insulated: true, pins: [[motorId, motorPin2], ['d_fly', 'A'], ['usb1', 'GND']] },
      ...(input.extraGroundPins.length > 0
        ? [{ name: 'gnd', pins: [['usb1', 'GND'] as [string, string], ...input.extraGroundPins] }]
        : []),
    ];
    if (input.extraGroundPins.length > 0) {
      nets.pop();
      nets[nets.length - 1] = {
        name: 'gnd',
        pins: [['usb1', 'GND'], [motorId, motorPin2], ['d_fly', 'A'], ...input.extraGroundPins],
      };
    }
    return { parts, nets, switchPartId: 'sw1' };
  }

  // 'speed-board' (and any legacy '555-knob' request): single 1803BK PWM speed board (2.2-15 V)
  // Stands on 4 corner wire legs at z = -7.5 (2.6 mm >= 2.0 mm free below -1.9 mm pin tips).
  if (input.controlMode === 'speed-board' || input.controlMode === '555-knob') {
    const boardZ = r3(FLOOR_Z_MM + SPEED_BOARD_1803BK.belowBoardBottomMm + SPEED_BOARD_1803BK.minClearanceUnderBoardMm + 0.6); // -7.5 mm
    if (powerSource === 'cell-18650') {
      const parts: SpecPart[] = [
        ...cellParts(r3(cx - 50), r3(py - 2), r3(cx - 4), r3(cx - 4)),
        kineticPart('spd1', SPEED_BOARD_1803BK.partType, [r3(cx + 22), r3(py - 2), boardZ], [0, 0, -90], knobLabel),
        kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [r3(cx + 54), r3(py + 6), 0], [0, 0, 360], ballastLabel),
      ];
      const nets: SpecNet[] = [
        { name: 'vbat_raw', insulated: true, pins: [['bat1', '+'], ['fuse_cell', '1']] },
        { name: 'vbat_fused', insulated: true, pins: [['fuse_cell', '2'], ['sw_pwr', '1']] },
        {
          name: 'vbus_in',
          insulated: true,
          pins: [['sw_pwr', '2'], ['spd1', 'Power+'], ...input.extraSwitchedPlusPins],
        },
        { name: 'v_spd_out', insulated: true, pins: [['spd1', 'Motor+'], ['r_lim', '1']] },
        { name: 'v_motor', insulated: true, pins: [['r_lim', '2'], [motorId, motorPin1]] },
        { name: 'm_drain', insulated: true, pins: [['spd1', 'Motor-'], [motorId, motorPin2]] },
        {
          name: 'gnd',
          pins: [['bat1', '-'], ['spd1', 'Power-'], ...input.extraGroundPins],
        },
      ];
      return { parts, nets, switchPartId: 'sw_pwr', speedKnobPartId: 'spd1' };
    }
    const parts: SpecPart[] = [
      kineticPart('usb1', 'af-4090-usbc-breakout', [r3(cx - 36), py, -4], [0, 0, 360], 'USB-C 5V in'),
      kineticPart('spd1', SPEED_BOARD_1803BK.partType, [r3(cx), py, boardZ], [0, 0, -90], knobLabel),
      kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [r3(cx + 34), r3(py + 6), 0], [0, 0, 360], ballastLabel),
    ];
    const nets: SpecNet[] = [
      {
        name: 'vbus_in',
        insulated: true,
        pins: [['usb1', 'VBUS'], ['spd1', 'Power+'], ...input.extraSwitchedPlusPins],
      },
      { name: 'v_spd_out', insulated: true, pins: [['spd1', 'Motor+'], ['r_lim', '1']] },
      { name: 'v_motor', insulated: true, pins: [['r_lim', '2'], [motorId, motorPin1]] },
      { name: 'm_drain', insulated: true, pins: [['spd1', 'Motor-'], [motorId, motorPin2]] },
      {
        name: 'gnd',
        pins: [['usb1', 'GND'], ['spd1', 'Power-'], ...input.extraGroundPins],
      },
    ];
    return { parts, nets, switchPartId: 'spd1', speedKnobPartId: 'spd1' };
  }

  // 'pico-knob': Raspberry Pi Pico (fed through VSYS 1.8-5.5 V on 18650, or VBUS on USB-C) + 1803BK speed board + current limiter
  const boardZ = r3(FLOOR_Z_MM + SPEED_BOARD_1803BK.belowBoardBottomMm + SPEED_BOARD_1803BK.minClearanceUnderBoardMm + 0.6); // -7.5 mm
  if (powerSource === 'cell-18650') {
    const parts: SpecPart[] = [
      kineticPart(
        'bat1',
        'cell18650-tabs',
        [r3(cx - 64), r3(py - 26), cellZ],
        [0, 0, 360],
        '18650 cell with factory solder tabs (3.7 V, 2500 mAh, 43.8-46 g)',
      ),
      kineticPart('fuse_cell', 'kc-fuseholder-tr5-littel', [r3(cx - 68), r3(py - 4), -2], [0, 0, 360], 'Fast 500 mA TR5 fuse at + tab'),
      kineticPart('sw_pwr', 'sf-sw-slide-spdt', [r3(cx - 52), r3(py - 2), 0], [0, 0, 90], 'Power slide switch'),
      kineticPart('u1', 'pico', [r3(cx - 22), py, -2], [0, 0, 90], 'Raspberry Pi Pico (VSYS 1.8-5.5 V)'),
      kineticPart('spd1', SPEED_BOARD_1803BK.partType, [r3(cx + 22), py, boardZ], [0, 0, -90], knobLabel),
      kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [r3(cx + 58), r3(py + 10), 2], [0, 0, 360], ballastLabel),
    ];
    const nets: SpecNet[] = [
      { name: 'vbat_raw', insulated: true, pins: [['bat1', '+'], ['fuse_cell', '1']] },
      { name: 'vbat_fused', insulated: true, pins: [['fuse_cell', '2'], ['sw_pwr', '1']] },
      {
        name: 'vbus_in',
        insulated: true,
        pins: [['sw_pwr', '2'], ['u1', 'VSYS'], ['spd1', 'Power+'], ...input.extraSwitchedPlusPins],
      },
      { name: 'v_spd_out', insulated: true, pins: [['spd1', 'Motor+'], ['r_lim', '1']] },
      { name: 'v_motor', insulated: true, pins: [['r_lim', '2'], [motorId, motorPin1]] },
      { name: 'm_drain', insulated: true, pins: [['spd1', 'Motor-'], [motorId, motorPin2]] },
      {
        name: 'gnd',
        pins: [
          ['bat1', '-'],
          ['u1', 'GND3'],
          ['u1', 'GND7'],
          ['spd1', 'Power-'],
          ...input.extraGroundPins,
        ],
      },
    ];
    return { parts, nets, switchPartId: 'sw_pwr', speedKnobPartId: 'spd1' };
  }
  const parts: SpecPart[] = [
    kineticPart('usb1', 'af-4090-usbc-breakout', [r3(cx - 66), py, -4], [0, 0, 360], 'USB-C 5V in'),
    kineticPart('u1', 'pico', [r3(cx - 24), py, -2], [0, 0, 90], 'Raspberry Pi Pico'),
    kineticPart('spd1', SPEED_BOARD_1803BK.partType, [r3(cx + 22), py, boardZ], [0, 0, -90], knobLabel),
    kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [r3(cx + 54), r3(py + 6), 0], [0, 0, 360], ballastLabel),
  ];
  const nets: SpecNet[] = [
    {
      name: 'vbus_in',
      insulated: true,
      pins: [['usb1', 'VBUS'], ['u1', 'VBUS'], ['spd1', 'Power+'], ...input.extraSwitchedPlusPins],
    },
    { name: 'v_spd_out', insulated: true, pins: [['spd1', 'Motor+'], ['r_lim', '1']] },
    { name: 'v_motor', insulated: true, pins: [['r_lim', '2'], [motorId, motorPin1]] },
    { name: 'm_drain', insulated: true, pins: [['spd1', 'Motor-'], [motorId, motorPin2]] },
    {
      name: 'gnd',
      pins: [
        ['usb1', 'GND'],
        ['u1', 'GND3'],
        ['u1', 'GND7'],
        ['spd1', 'Power-'],
        ...input.extraGroundPins,
      ],
    },
  ];
  return { parts, nets, switchPartId: 'spd1', speedKnobPartId: 'spd1' };
}

/**
 * Compact 1.0 mm brass control-panel stand holding the 1803BK speed board on 4 corner wire legs
 * (>= 2 mm clear under pins) plus vertical/V-posts for USB-C, limiter, and base LEDs against 10 N / 2 N pushes.
 */
export function buildControlPanelStand(spec: Spec, idPrefix: string): KineticWireGroup | null {
  const byId = new Map(spec.parts.map(p => [p.id, p]));
  const targets: { id: string; dx: number; dy: number; dz: number }[] = [
    { id: 'usb1', dx: 0, dy: -3.2, dz: 2.0 },
    { id: 'fuse_cell', dx: 0, dy: 5.3, dz: 1.5 },
    { id: 'sw_pwr', dx: -3.4, dy: 0, dz: 3.5 },
    { id: 'sw1', dx: 0, dy: -6.35, dz: 5.5 },
    { id: 'pot1', dx: 0, dy: -3.0, dz: 4.0 },
    { id: 'ptc_wheel', dx: 0, dy: 2.6, dz: 3.0 },
    { id: 'r_lim', dx: 0, dy: 3.0, dz: -2.5 },
    { id: 'd_fly', dx: 0, dy: 1.7, dz: 1.5 },
    { id: 'r_wheel', dx: 0, dy: 2.0, dz: 1.5 },
    { id: 'led_t1', dx: 0, dy: 3.3, dz: 3.5 },
    { id: 'r_t2', dx: 0, dy: 0, dz: -0.4 },
    { id: 'led_t2', dx: 0, dy: 3.3, dz: 3.5 },
    { id: 'r_tail', dx: 0, dy: 2.6, dz: 1.5 },
    { id: 'r_l1', dx: 0, dy: 0, dz: -0.4 },
    { id: 'r_l2', dx: 0, dy: 0, dz: -0.4 },
    { id: 'r_l3', dx: 0, dy: 0, dz: -0.4 },
    { id: 'r_l4', dx: 0, dy: 0, dz: -0.4 },
    { id: 'j_mot', dx: 2.2, dy: 0, dz: 3.0 },
  ];

  const paths: V3[][] = [];
  const joints: V3[] = [];

  // 4 wire legs through the 1803BK speed board's 3.2 mm corner holes (+-13.1, +-13.1); carousel splays 5 mm for 15 N push
  const spd = byId.get('spd1');
  if (spd && spd.type === SPEED_BOARD_1803BK.partType) {
    const stand = buildSpeedBoardStand(spd, FLOOR_Z_MM, idPrefix === 'carousel' ? 5.0 : 0);
    paths.push(...stand.paths);
    joints.push(...stand.joints);
  }

  // Small 1.0 mm brass anti-roll cradle hugging the middle of a horizontal tabbed 18650 cell lying on the wood
  const bat = byId.get('bat1');
  if (bat && (bat.type.startsWith('cell18650-tabs') || bat.type === 'cell18650-protected-tabs')) {
    const cradle = buildCellCradle(bat, FLOOR_Z_MM);
    paths.push(...cradle.paths);
    joints.push(...cradle.joints);
  }

  for (const t of targets) {
    const p = byId.get(t.id);
    if (!p) continue;
    const gx = p.pos[0] + t.dx;
    const gy = p.pos[1] + t.dy;
    const grip = pt3(gx, gy, p.pos[2] + t.dz);
    if (t.id === 'sw_pwr') {
      // Symmetric 4-leg A-frame straddling BOTH flanks of the slide switch body (clear of pins along Y) — survives 15 N in X & Y;
      // pull the +X feet in only when a Pico sits immediately to the right (pico-knob layout).
      const picoRight = byId.get('u1');
      const rightFootDx = picoRight && picoRight.pos[0] > p.pos[0] && picoRight.pos[0] - p.pos[0] < 36 ? 2.6 : 9.5;
      const gL = pt3(p.pos[0] - 2.6, p.pos[1], p.pos[2] + t.dz);
      const gR = pt3(p.pos[0] + 2.6, p.pos[1], p.pos[2] + t.dz);
      const f1 = pt3(p.pos[0] - 9.5, p.pos[1] - 8.5, FLOOR_Z_MM);
      const f2 = pt3(p.pos[0] - 9.5, p.pos[1] + 8.5, FLOOR_Z_MM);
      const f3 = pt3(p.pos[0] + rightFootDx, p.pos[1] - 8.5, FLOOR_Z_MM);
      const f4 = pt3(p.pos[0] + rightFootDx, p.pos[1] + 8.5, FLOOR_Z_MM);
      paths.push([f1, gL, f2], [f3, gR, f4]);
      joints.push(f1, f2, f3, f4, gL, gR);
    } else if (t.id === 'sw1') {
      const f1 = pt3(gx - 6.8, gy - 6.8, FLOOR_Z_MM);
      const f2 = pt3(gx + 6.8, gy - 6.8, FLOOR_Z_MM);
      const f3 = pt3(gx, gy - 0.5, FLOOR_Z_MM);
      const f4 = pt3(gx, gy - 8.5, FLOOR_Z_MM);
      paths.push([f1, grip, f2], [f3, grip, f4]);
      joints.push(f1, f2, f3, f4, grip);
    } else if (t.id === 'pot1') {
      const f1 = pt3(gx - 6.0, gy - 6.5, FLOOR_Z_MM);
      const f2 = pt3(gx + 6.0, gy - 6.5, FLOOR_Z_MM);
      const f3 = pt3(gx, gy, FLOOR_Z_MM);
      paths.push([f1, grip, f2], [grip, f3]);
      joints.push(f1, f2, f3, grip);
    } else if (t.id === 'usb1') {
      // Twin-grip splayed 4-leg truss strictly outside the -Y PCB edge (clear of socket mouth and PCB)
      const gL = pt3(gx - 5.5, gy, p.pos[2] + t.dz);
      const gR = pt3(gx + 5.5, gy, p.pos[2] + t.dz);
      const f1 = pt3(gx - 9.5, gy - 5.5, FLOOR_Z_MM);
      const f2 = pt3(gx - 1.5, gy - 0.5, FLOOR_Z_MM);
      const f3 = pt3(gx + 9.5, gy - 5.5, FLOOR_Z_MM);
      const f4 = pt3(gx + 1.5, gy - 0.5, FLOOR_Z_MM);
      paths.push([f1, gL, f2], [f3, gR, f4], [gL, gR]);
      joints.push(f1, f2, f3, f4, gL, gR);
    } else if (t.id === 'ptc_wheel') {
      const f1 = pt3(gx - 5.0, gy + 5.0, FLOOR_Z_MM);
      const f2 = pt3(gx + 5.0, gy + 5.0, FLOOR_Z_MM);
      const f3 = pt3(gx, gy, FLOOR_Z_MM);
      paths.push([f1, grip, f2], [grip, f3]);
      joints.push(f1, f2, f3, grip);
    } else if (t.id === 'j_mot') {
      // Two straight legs: one piece bent at the grip would need two bends 2.3 mm apart.
      const f1 = pt3(gx + 3.0, gy - 3.5, FLOOR_Z_MM);
      const f2 = pt3(gx + 3.0, gy + 3.5, FLOOR_Z_MM);
      paths.push([f1, grip], [grip, f2]);
      joints.push(f1, f2, grip);
    } else if (t.id === 'r_lim') {
      const f1 = pt3(gx - 6.8, gy + 4.0, FLOOR_Z_MM);
      const f2 = pt3(gx + 6.8, gy + 4.0, FLOOR_Z_MM);
      const f3 = pt3(gx, gy - 3.5, FLOOR_Z_MM);
      const f4 = pt3(gx, gy + 6.5, FLOOR_Z_MM);
      paths.push([f1, grip, f2], [f3, grip, f4]);
      joints.push(f1, f2, f3, f4, grip);
    } else if (t.id === 'led_t1' || t.id === 'led_t2' || t.id === 'fuse_cell') {
      const f1 = pt3(gx - 3.5, gy + 2.5, FLOOR_Z_MM);
      const f2 = pt3(gx + 3.5, gy + 2.5, FLOOR_Z_MM);
      paths.push([f1, grip, f2]);
      joints.push(f1, f2, grip);
    } else if (t.id === 'r_tail') {
      const f1 = pt3(gx - 3.5, gy + 3.5, FLOOR_Z_MM);
      const f2 = pt3(gx + 3.5, gy + 3.5, FLOOR_Z_MM);
      paths.push([f1, grip, f2]);
      joints.push(f1, f2, grip);
    } else {
      const foot = pt3(gx, gy + (t.id.startsWith('r_l') || t.id === 'r_t2' ? 3.5 : 0), FLOOR_Z_MM);
      paths.push([foot, grip]);
      joints.push(foot, grip);
    }
  }

  if (paths.length === 0) return null;

  return {
    id: `${idPrefix}-panel-stand`,
    label: 'Brass control-panel base stand legs',
    netName: null,
    wireDiameterMm: 1.0,
    material: 'brass',
    paths,
    joints,
  };
}

export type PanelSupportTarget = {
  id: string;
  dx: number;
  dy: number;
  dz: number;
  style?: 'vleg-front' | 'vleg-back' | 'tripod-front' | 'tripod-back';
};

/**
 * Builds a 1.0 mm brass support stand for control-panel electronics & hand controls
 * where every single wire piece is >= 10.0 mm (V-legs, tripods, and 1803BK corner legs).
 */
export function buildTenMmPanelStand(
  spec: Spec,
  idPrefix: string,
  extraTargets: PanelSupportTarget[] = [],
): KineticWireGroup | null {
  const byId = new Map(spec.parts.map(p => [p.id, p]));
  const defaultTargets: PanelSupportTarget[] = [
    { id: 'usb1', dx: 0, dy: -3.2, dz: 2.0, style: 'vleg-front' },
    { id: 'sw1', dx: 0, dy: -6.35, dz: 5.5, style: 'tripod-front' },
    { id: 'btn_start', dx: 0, dy: -3.55, dz: 3.5, style: 'tripod-front' },
    { id: 'r_lim', dx: 0, dy: 3.0, dz: -2.0, style: 'tripod-back' },
    { id: 'd_fly', dx: 0, dy: 1.7, dz: 1.5, style: 'vleg-back' },
    { id: 'u1', dx: -16.0, dy: -11.05, dz: 1.5, style: 'vleg-front' },
    { id: 'j_servo', dx: 0, dy: 4.36, dz: 1.8, style: 'vleg-back' },
  ];

  const seen = new Set<string>();
  const allTargets: PanelSupportTarget[] = [];
  for (const t of [...extraTargets, ...defaultTargets]) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    allTargets.push(t);
  }

  const paths: V3[][] = [];
  const joints: V3[] = [];

  // For the 1803BK speed board on radar (every wire >= 10 mm!): 2 continuous U-bent pairs of corner legs (~40 mm each!)
  const spd = byId.get('spd1');
  if (spd && spd.type === SPEED_BOARD_1803BK.partType) {
    const stand = buildSpeedBoardStand(spd, FLOOR_Z_MM);
    paths.push(...stand.paths);
    joints.push(...stand.joints);
  }
  const bat = byId.get('bat1');
  if (bat && (bat.type.startsWith('cell18650-tabs') || bat.type === 'cell18650-protected-tabs')) {
    const cradle = buildCellCradle(bat, FLOOR_Z_MM);
    paths.push(...cradle.paths);
    joints.push(...cradle.joints);
  }

  for (const t of allTargets) {
    const p = byId.get(t.id);
    if (!p) continue;
    const gx = p.pos[0] + t.dx;
    const gy = p.pos[1] + t.dy;
    const grip = pt3(gx, gy, p.pos[2] + t.dz);
    const dirY = t.style === 'vleg-back' || t.style === 'tripod-back' ? 1 : -1;

    if (t.style === 'tripod-front' || t.style === 'tripod-back') {
      const f1 = pt3(gx - 6.8, gy + dirY * 6.8, FLOOR_Z_MM);
      const f2 = pt3(gx + 6.8, gy + dirY * 6.8, FLOOR_Z_MM);
      const f3 = pt3(gx, gy + dirY * 0.5, FLOOR_Z_MM);
      const f4 = pt3(gx, gy + dirY * 8.5, FLOOR_Z_MM);
      paths.push([f1, grip, f2], [f3, grip, f4]);
      joints.push(f1, f2, f3, f4, grip);
    } else {
      const f1 = pt3(gx - 3.6, gy + dirY * 2.8, FLOOR_Z_MM);
      const f2 = pt3(gx + 3.6, gy + dirY * 2.8, FLOOR_Z_MM);
      paths.push([f1, grip, f2]);
      joints.push(f1, f2, grip);
    }
  }

  if (paths.length === 0) return null;
  return {
    id: `${idPrefix}-panel-stand`,
    label: 'Brass control-panel base stand legs',
    netName: null,
    wireDiameterMm: 1.0,
    material: 'brass',
    paths,
    joints,
  };
}
