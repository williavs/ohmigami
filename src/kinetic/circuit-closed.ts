// Real electrical & slip-contact closure check for Play mode:
// LEDs light and the motor turns ONLY when a continuous unbroken, unshorted path exists from supply + to GND.
import { segmentMinDist3 } from '../engine/obb.ts';
import type { Built, Spec } from '../types.ts';
import { RADAR_SWEEP_SECTOR_DEG } from './radar.ts';
import { CONTACT_TOUCH_GAP_TOL_MM } from './servo-gate.ts';
import type { KineticPose, KineticSpec } from './types.ts';

const SUPPLY_PLUS_PINS: Record<string, string> = {
  'kc-batteryholder-18650': '+',
  'holder-18650-open': '+',
  'cell18650-tabs': '+',
  'cell18650-tabs-blue': '+',
  'cell18650-tabs-red': '+',
  'cell18650-protected-tabs': '+',
  cell18650: '+',
  'af-2465-powerboost-1000c': '5V',
  'af-4090-usbc-breakout': 'VBUS',
  power: '5.0V',
  charger: '5V',
};

const SUPPLY_GND_PINS: Record<string, string> = {
  'kc-batteryholder-18650': '-',
  'holder-18650-open': '-',
  'cell18650-tabs': '-',
  'cell18650-tabs-blue': '-',
  'cell18650-tabs-red': '-',
  'cell18650-protected-tabs': '-',
  cell18650: '-',
  'af-2465-powerboost-1000c': 'GND',
  'af-4090-usbc-breakout': 'GND',
  power: 'GND',
  charger: 'GND',
};

const TWO_PIN_PASSIVES = new Set([
  'resistor',
  'kc-r-axial-din0414-l11-9',
  'kc-r-axial-din0411-l9-9m',
  'kc-r-axial-din0309-l9-0m',
  'kc-fuseholder-tr5-littel',
  'kc-ptc-0zre0025ff',
  'kc-ptc-0zre0055ff',
]);

export type ClosedCircuitState = {
  motorPowered: boolean;
  litPartIds: Set<string>;
  litRimLedIds: Set<string>;
};

export function evaluateClosedCircuit(
  spec: Spec,
  built: Built,
  kineticSpec: KineticSpec,
  pose: KineticPose,
  opts: { switchClosed: boolean; pwmDuty: number; cyclePhase01?: number },
): ClosedCircuitState {
  const empty: ClosedCircuitState = {
    motorPowered: false,
    litPartIds: new Set(),
    litRimLedIds: new Set(),
  };

  // Any power-to-ground short collapses the supply rail immediately
  const hasPowerShort = built.faults.some(
    f => f.kind === 'short' || (f.kind === 'touch' && f.nets.some(n => /vbus|vbat|v5|v_run|gnd/i.test(n))),
  );
  if (hasPowerShort) return empty;

  const openNets = new Set(built.faults.filter(f => f.kind === 'open').flatMap(f => f.nets));
  const validNets = spec.nets.filter(n => !openNets.has(n.name) && n.pins.length >= 2);
  const partById = new Map(spec.parts.map(p => [p.id, p]));

  const netOfPin = new Map<string, string>();
  const keyOf = (partId: string, pinName: string) => `${partId}:${pinName}`;
  for (const net of validNets) {
    for (const [partId, pinName] of net.pins) {
      netOfPin.set(keyOf(partId, pinName), net.name);
    }
  }

  // Build adjacency of nets across closed series passives & switches (for + side and GND side separately)
  const plusReachableNets = new Set<string>();
  const gndReachableNets = new Set<string>();

  for (const part of spec.parts) {
    const plusPin = SUPPLY_PLUS_PINS[part.type];
    if (plusPin) {
      const n = netOfPin.get(keyOf(part.id, plusPin));
      if (n) plusReachableNets.add(n);
    }
    const gndPin = SUPPLY_GND_PINS[part.type];
    if (gndPin) {
      const n = netOfPin.get(keyOf(part.id, gndPin));
      if (n) gndReachableNets.add(n);
    }
  }

  // Propagate + rail across series resistors, fuses, and closed slide switches
  let changed = true;
  while (changed) {
    changed = false;
    for (const part of spec.parts) {
      const isPassive = TWO_PIN_PASSIVES.has(part.type) || part.type.startsWith('kc-r-');
      const isClosedSwitch =
        (part.type === 'sf-sw-slide-spdt' || part.type === 'kc-sw-slide-ck-os102011') &&
        opts.switchClosed;
      if (!isPassive && !isClosedSwitch) continue;

      const pinPairs: [string, string][] = isClosedSwitch
        ? [['1', '2']]
        : [['Pin 0', 'Pin 1'], ['1', '2']];

      for (const [pa, pb] of pinPairs) {
        const na = netOfPin.get(keyOf(part.id, pa));
        const nb = netOfPin.get(keyOf(part.id, pb));
        if (!na || !nb) continue;
        if (plusReachableNets.has(na) && !plusReachableNets.has(nb)) {
          plusReachableNets.add(nb);
          changed = true;
        } else if (plusReachableNets.has(nb) && !plusReachableNets.has(na)) {
          plusReachableNets.add(na);
          changed = true;
        }
      }
    }
  }

  // Propagate GND across closed low-side MOSFET (q1: Drain='2', Source='3', Gate='1')
  // when either a Pico or a 555 PWM pulse generator is powered and duty >= minPwmDuty.
  const picoPowered = spec.parts.some(p => {
    if (p.type !== 'pico' && p.type !== 'kc-pico-2-w') return false;
    const vbusNet = netOfPin.get(keyOf(p.id, 'VBUS')) ?? netOfPin.get(keyOf(p.id, 'VSYS'));
    const hasGnd = Array.from({ length: 8 }, (_, idx) => netOfPin.get(keyOf(p.id, `GND${idx + 1}`))).some(
      gn => gn && gndReachableNets.has(gn),
    );
    return Boolean(vbusNet && plusReachableNets.has(vbusNet) && hasGnd);
  });

  const ne555Powered = spec.parts.some(p => {
    if (p.type !== 'ne555' && p.type !== 'kc-dip-8-w7-62mm') return false;
    const vccNet = netOfPin.get(keyOf(p.id, 'Vcc Supply Voltage')) ?? netOfPin.get(keyOf(p.id, '8'));
    const gndNet = netOfPin.get(keyOf(p.id, 'Ground')) ?? netOfPin.get(keyOf(p.id, '1'));
    const outNet = netOfPin.get(keyOf(p.id, 'Output')) ?? netOfPin.get(keyOf(p.id, '3'));
    return Boolean(vccNet && plusReachableNets.has(vccNet) && gndNet && gndReachableNets.has(gndNet) && outNet);
  });

  const minDuty = built.kinetic?.drive.minPwmDuty ?? 0.42;
  const mosfetConducting = (picoPowered || ne555Powered) && opts.pwmDuty >= minDuty - 1e-3;
  const gndMotorNets = new Set(gndReachableNets);
  if (mosfetConducting) {
    for (const part of spec.parts) {
      if (!part.type.includes('to-220') && part.type !== 'npn') continue;
      const gateNet = netOfPin.get(keyOf(part.id, '1')) ?? netOfPin.get(keyOf(part.id, 'B'));
      const drainNet = netOfPin.get(keyOf(part.id, '2')) ?? netOfPin.get(keyOf(part.id, 'C'));
      const sourceNet = netOfPin.get(keyOf(part.id, '3')) ?? netOfPin.get(keyOf(part.id, 'E'));
      if (gateNet && drainNet && sourceNet && gndMotorNets.has(sourceNet)) {
        gndMotorNets.add(drainNet);
      }
    }
  }

  // Propagate + from powered Pico GPIO pins to LED branches (radar sweep LED + rocket countdown/engine LEDs)
  if (picoPowered && opts.switchClosed && (kineticSpec.kind === 'radar' || kineticSpec.kind === 'rocket-pad')) {
    const picoPart = spec.parts.find(p => p.type === 'pico' || p.type === 'kc-pico-2-w');
    if (picoPart) {
      const wrappedDeg = ((((pose.primaryAngleRad * 180) / Math.PI) % 360) + 540) % 360 - 180;
      const radarSweepLit = Math.abs(wrappedDeg) <= RADAR_SWEEP_SECTOR_DEG;

      // Determine which rocket LEDs are energized at the current countdown phase & arm swing angle
      const allowedRocketLeds = new Set<string>();
      if (kineticSpec.kind === 'rocket-pad') {
        const angleDeg = (pose.primaryAngleRad * 180) / Math.PI;
        const armsClear = angleDeg <= -Math.min(30, kineticSpec.swingAngleDeg * 0.55);
        const phase = opts.cyclePhase01;
        const cd = kineticSpec.countdownLedPartIds;
        if (phase === undefined) {
          for (const id of cd) allowedRocketLeds.add(id);
          if (armsClear) for (const id of kineticSpec.engineLedPartIds) allowedRocketLeds.add(id);
        } else {
          if (cd[0]) allowedRocketLeds.add(cd[0]);
          if (phase >= 0.16 && phase < 0.84 && cd[1]) allowedRocketLeds.add(cd[1]);
          if (phase >= 0.32 && phase < 0.84 && cd[2]) allowedRocketLeds.add(cd[2]);
          if (armsClear && phase >= 0.42 && phase <= 0.82) {
            for (const id of kineticSpec.engineLedPartIds) allowedRocketLeds.add(id);
          }
        }
      }

      for (const net of validNets) {
        const picoPin = net.pins.find(([id, pin]) => id === picoPart.id && /^GP\d+$/.test(pin));
        if (!picoPin) continue;
        // Trace target LED reached from this GPIO (directly or across one series resistor)
        let targetLedId: string | null = null;
        for (const [otherId, otherPin] of net.pins) {
          if (otherId === picoPart.id) continue;
          const other = partById.get(otherId);
          if (!other) continue;
          if (other.type === 'led' || other.type.startsWith('kc-led-')) {
            targetLedId = otherId;
          } else if (TWO_PIN_PASSIVES.has(other.type) || other.type.startsWith('kc-r-')) {
            const farPin = otherPin === 'Pin 0' ? 'Pin 1' : otherPin === 'Pin 1' ? 'Pin 0' : otherPin === '1' ? '2' : '1';
            const farNetName = netOfPin.get(keyOf(otherId, farPin));
            const farNet = farNetName ? validNets.find(vn => vn.name === farNetName) : undefined;
            const ledHit = farNet?.pins.find(([fid]) => {
              const fp = partById.get(fid);
              return fp && (fp.type === 'led' || fp.type.startsWith('kc-led-'));
            });
            if (ledHit) targetLedId = ledHit[0];
          }
        }
        if (kineticSpec.kind === 'radar' && targetLedId === kineticSpec.sweepLedPartId && !radarSweepLit) continue;
        if (kineticSpec.kind === 'rocket-pad' && targetLedId && !allowedRocketLeds.has(targetLedId)) continue;
        plusReachableNets.add(net.name);
      }
      // Re-propagate across series resistors attached to energized Pico GPIOs
      let gpioChanged = true;
      while (gpioChanged) {
        gpioChanged = false;
        for (const part of spec.parts) {
          if (!TWO_PIN_PASSIVES.has(part.type) && !part.type.startsWith('kc-r-')) continue;
          for (const [pa, pb] of [['Pin 0', 'Pin 1'], ['1', '2']] as [string, string][]) {
            const na = netOfPin.get(keyOf(part.id, pa));
            const nb = netOfPin.get(keyOf(part.id, pb));
            if (!na || !nb) continue;
            if (plusReachableNets.has(na) && !plusReachableNets.has(nb)) {
              plusReachableNets.add(nb);
              gpioChanged = true;
            } else if (plusReachableNets.has(nb) && !plusReachableNets.has(na)) {
              plusReachableNets.add(na);
              gpioChanged = true;
            }
          }
        }
      }
    }
  }

  // For servo-gate, servo-driven radar, and rocket-pad: verify 3-pin servo header power & PWM signal
  let servoPowered = false;
  if (
    ((kineticSpec.kind === 'radar' && kineticSpec.driveMode === 'servo') || kineticSpec.kind === 'rocket-pad') &&
    built.kinetic
  ) {
    const hdr = kineticSpec.servoHeaderPartId ? partById.get(kineticSpec.servoHeaderPartId) : undefined;
    if (hdr) {
      const gNet = netOfPin.get(keyOf(hdr.id, '1'));
      const vNet = netOfPin.get(keyOf(hdr.id, '2'));
      const sNet = netOfPin.get(keyOf(hdr.id, '3'));
      servoPowered = Boolean(
        picoPowered &&
        gNet && gndReachableNets.has(gNet) &&
        vNet && plusReachableNets.has(vNet) &&
        sNet,
      );
    }
  }
  if (kineticSpec.kind === 'servo-gate' && built.kinetic) {
    const hdr = partById.get(kineticSpec.servoHeaderPartId);
    if (hdr) {
      const gNet = netOfPin.get(keyOf(hdr.id, '1'));
      const vNet = netOfPin.get(keyOf(hdr.id, '2'));
      const sNet = netOfPin.get(keyOf(hdr.id, '3'));
      servoPowered = Boolean(
        picoPowered &&
        gNet && gndReachableNets.has(gNet) &&
        vNet && plusReachableNets.has(vNet) &&
        sNet,
      );
    }
    const armBody = pose.movingBodies.find(b => b.id === 'servo-gate-arm');
    const anvilGroup = built.kinetic.stationaryStructures.find(s => s.id === 'servo-contact-anvil');
    if (armBody && anvilGroup && plusReachableNets.has(kineticSpec.gateInNetName)) {
      let minCenterDist = Infinity;
      for (const armPoly of armBody.paths) {
        for (let ai = 0; ai < armPoly.length - 1; ai++) {
          const a0 = armPoly[ai], a1 = armPoly[ai + 1];
          for (const anvPoly of anvilGroup.paths) {
            for (let bi = 0; bi < anvPoly.length - 1; bi++) {
              const b0 = anvPoly[bi], b1 = anvPoly[bi + 1];
              const d = segmentMinDist3(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]);
              if (d < minCenterDist) minCenterDist = d;
            }
          }
        }
      }
      const surfaceGap = minCenterDist - (armBody.wireDiameterMm * 0.5 + anvilGroup.wireDiameterMm * 0.5);
      if (surfaceGap <= CONTACT_TOUCH_GAP_TOL_MM) {
        plusReachableNets.add(kineticSpec.gateOutNetName);
      }
    }
  }

  // Check if motor M1 & M2 (or base 2-pin motor header feeding sleeved soft wires to an elevated hub motor) sit across energized + and motor-return GND
  const motorPart = partById.get(kineticSpec.motorPartId);
  // Propagate power & motor return across 1803BK PWM speed controller board when switch is closed and duty >= minDuty
  for (const part of spec.parts) {
    if (part.type !== 'pwm-speed-board-1803bk') continue;
    const pPlus = netOfPin.get(keyOf(part.id, 'Power+'));
    const pMinus = netOfPin.get(keyOf(part.id, 'Power-'));
    const mPlus = netOfPin.get(keyOf(part.id, 'Motor+'));
    const mMinus = netOfPin.get(keyOf(part.id, 'Motor-'));
    if (
      pPlus && pMinus &&
      plusReachableNets.has(pPlus) &&
      gndReachableNets.has(pMinus) &&
      opts.switchClosed &&
      opts.pwmDuty >= minDuty - 1e-3
    ) {
      if (mPlus) plusReachableNets.add(mPlus);
      if (mMinus) gndMotorNets.add(mMinus);
      // Re-propagate plus across series current limiter (r_lim) on Motor+
      for (const res of spec.parts) {
        if (!TWO_PIN_PASSIVES.has(res.type) && !res.type.startsWith('kc-r-')) continue;
        for (const [pa, pb] of [['Pin 0', 'Pin 1'], ['1', '2']] as [string, string][]) {
          const na = netOfPin.get(keyOf(res.id, pa));
          const nb = netOfPin.get(keyOf(res.id, pb));
          if (!na || !nb) continue;
          if (plusReachableNets.has(na)) plusReachableNets.add(nb);
          if (plusReachableNets.has(nb)) plusReachableNets.add(na);
        }
      }
    }
  }
  let motorPowered = servoPowered;
  if (!motorPowered && kineticSpec.kind === 'ferris-wheel' && kineticSpec.motorHeaderPartId) {
    const hdr = partById.get(kineticSpec.motorHeaderPartId);
    if (hdr) {
      const p1Net = netOfPin.get(keyOf(hdr.id, '1'));
      const p2Net = netOfPin.get(keyOf(hdr.id, '2'));
      if (p1Net && p2Net) {
        motorPowered =
          (plusReachableNets.has(p1Net) && gndMotorNets.has(p2Net)) ||
          (plusReachableNets.has(p2Net) && gndMotorNets.has(p1Net));
      }
    }
  }
  if (!motorPowered && motorPart) {
    const m1Net = netOfPin.get(keyOf(motorPart.id, 'tab_a')) ?? netOfPin.get(keyOf(motorPart.id, 'M1'));
    const m2Net = netOfPin.get(keyOf(motorPart.id, 'tab_b')) ?? netOfPin.get(keyOf(motorPart.id, 'M2'));
    if (m1Net && m2Net) {
      motorPowered =
        (plusReachableNets.has(m1Net) && gndMotorNets.has(m2Net)) ||
        (plusReachableNets.has(m2Net) && gndMotorNets.has(m1Net));
    }
  }

  // Check every stationary LED part
  const litPartIds = new Set<string>();
  for (const part of spec.parts) {
    if (part.type !== 'led' && !part.type.startsWith('kc-led-')) continue;
    const anodeNet = netOfPin.get(keyOf(part.id, 'anode')) ?? netOfPin.get(keyOf(part.id, 'A')) ?? netOfPin.get(keyOf(part.id, '2'));
    const cathodeNet = netOfPin.get(keyOf(part.id, 'cathode')) ?? netOfPin.get(keyOf(part.id, 'K')) ?? netOfPin.get(keyOf(part.id, '1'));
    if (anodeNet && cathodeNet && plusReachableNets.has(anodeNet) && gndReachableNets.has(cathodeNet)) {
      litPartIds.add(part.id);
    }
  }

  // Check Ferris wheel rim LEDs fed through the two brass slip-contact bearings!
  const litRimLedIds = new Set<string>();
  if (kineticSpec.kind === 'ferris-wheel' && built.kinetic) {
    const plusSlipClosed = plusReachableNets.has(kineticSpec.plusNetName);
    const gndSlipClosed = gndReachableNets.has(kineticSpec.groundNetName);
    const leftBearing = built.kinetic.bearings.find(b => b.id === 'bearing-left-plus');
    const rightBearing = built.kinetic.bearings.find(b => b.id === 'bearing-right-ground');
    const leftWheel = pose.movingBodies.find(b => b.id === 'wheel-plus-side');
    const rightWheel = pose.movingBodies.find(b => b.id === 'wheel-ground-side');

    // Verify geometric axle-in-bearing contact at current pose
    const bearingContactOk = Boolean(
      leftBearing &&
      rightBearing &&
      leftWheel &&
      rightWheel &&
      Math.hypot(
        leftWheel.axisOrigin[0] - leftBearing.center[0],
        leftWheel.axisOrigin[2] - leftBearing.center[2],
      ) <= leftBearing.innerRadiusMm + 0.5 &&
      Math.hypot(
        rightWheel.axisOrigin[0] - rightBearing.center[0],
        rightWheel.axisOrigin[2] - rightBearing.center[2],
      ) <= rightBearing.innerRadiusMm + 0.5,
    );

    if (plusSlipClosed && gndSlipClosed && bearingContactOk) {
      if (leftWheel?.mountedLeds) {
        for (const rimLed of leftWheel.mountedLeds) {
          litRimLedIds.add(rimLed.id);
        }
      }
      // Seat LEDs powered via left (+) and right (GND) two-turn slip eyes on the rim pins
      const contacts = pose.poseContacts ?? [];
      for (const body of pose.movingBodies) {
        if (!body.id.startsWith('seat-') || !body.mountedLeds?.length) continue;
        const match = /^seat-(\d+)-plus$/.exec(body.id);
        if (!match) continue;
        const seatId = match[1];
        const hasPlusSlip = contacts.some(
          c => c.kind === 'slip-contact' && c.bodyIds.includes(`seat-${seatId}-plus`) && c.bodyIds.includes('wheel-plus-side'),
        );
        const hasGndSlip = contacts.some(
          c => c.kind === 'slip-contact' && c.bodyIds.includes(`seat-${seatId}-ground`) && c.bodyIds.includes('wheel-ground-side'),
        );
        if (hasPlusSlip && hasGndSlip) {
          for (const seatLed of body.mountedLeds) {
            litRimLedIds.add(seatLed.id);
          }
        }
      }
    }
  }

  if (kineticSpec.kind === 'helicopter' && kineticSpec.rotorPlusNetName && built.kinetic) {
    const plusSlipClosed = plusReachableNets.has(kineticSpec.rotorPlusNetName);
    const gndSlipClosed = gndReachableNets.has(kineticSpec.groundNetName);
    const rotorPlusBody = pose.movingBodies.find(b => b.id === 'helicopter-rotor-plus');
    if (plusSlipClosed && gndSlipClosed && rotorPlusBody?.mountedLeds) {
      for (const bladeLed of rotorPlusBody.mountedLeds) {
        litRimLedIds.add(bladeLed.id);
      }
    }
  }

  return { motorPowered, litPartIds, litRimLedIds };
}
