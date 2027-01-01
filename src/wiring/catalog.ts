// Honest per-part wiring classification across public/parts + public/lib.
// Every user-facing badge and reason is written for someone who has never read a datasheet.
// Stand-ins, unproven parts, wall-mains bricks, generic blank bodies, and bare pin headers are never marked 'works'.
import { UNPROVEN_PARTS } from '../checks/unproven.ts';
import type { CatalogEntry, PartsCatalog } from '../parts-library.ts';
import type { PartMeta } from '../types.ts';
import { NAMED_PART_BY_ID, isGenericPinHeader, packageChoicesFor } from './named-parts.ts';
import {
  AUDIO_TABLE,
  BATTERY_TABLE,
  BOARD_PROFILES,
  DCDC_78XX_IDS,
  DISPLAY_TABLE,
  DRIVER_TABLE,
  HIGH_VOLTAGE_BUZZERS,
  MODULE_TABLE,
  NUMBERED_RELAY_TABLE,
  POWER_MODULE_TABLE,
  SENSOR_TABLE,
  isMainsPart,
  type RelaySpec,
} from './tables.ts';
import type { CatalogWiringSummary, PartWiringInfo } from './types.ts';

function isProceduralBox(meta: PartMeta): boolean {
  return Boolean(meta.gap && /Procedural/i.test(meta.gap));
}

function isElectrolytic(id: string, meta: PartMeta): boolean {
  return /CP_|electrolytic/i.test(`${meta.source ?? ''} ${meta.name ?? ''} ${id}`) || id === 'ecap';
}

/** Extracts an IEC single-coil relay mapping (pins A1, A2 + COM/NO) when explicitly named on the model. */
export function resolveRelaySpec(id: string, meta: PartMeta): RelaySpec | undefined {
  if (NUMBERED_RELAY_TABLE[id]) return NUMBERED_RELAY_TABLE[id];
  const names = meta.pins.map(([n]) => n);
  if (!names.includes('A1') || !names.includes('A2')) return undefined;
  // Double-coil latching relays (B1/B2) need two separate set/reset drive wires.
  if (names.includes('B1') || names.includes('B2')) return undefined;
  if (names.includes('11') && names.includes('14')) {
    return {
      coilA: 'A1',
      coilB: 'A2',
      com: '11',
      no: '14',
      nc: names.includes('12') ? '12' : undefined,
      shield: names.includes('SH') ? 'SH' : undefined,
      coilV: 5,
      coilMa: 40,
      source: 'IEC relay terminal numbering (A1/A2 coil, 11 COM, 14 NO, 12 NC)',
    };
  }
  if (names.includes('13') && names.includes('14')) {
    return {
      coilA: 'A1',
      coilB: 'A2',
      com: '13',
      no: '14',
      shield: names.includes('SH') ? 'SH' : undefined,
      coilV: 5,
      coilMa: 25,
      source: 'IEC reed relay numbering (A1/A2 coil, 13/14 NO contact)',
    };
  }
  return undefined;
}

function minPinPitchMm(meta: PartMeta): number {
  const joined = new Set<string>();
  for (const [a, b] of meta.joined ?? []) {
    joined.add(`${a}\0${b}`);
    joined.add(`${b}\0${a}`);
  }
  let best = Infinity;
  for (let i = 0; i < meta.pins.length; i++) {
    const [na, pa] = meta.pins[i];
    for (let j = i + 1; j < meta.pins.length; j++) {
      const [nb, pb] = meta.pins[j];
      if (joined.has(`${na}\0${nb}`)) continue;
      const d = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
      if (d < best) best = d;
    }
  }
  return best;
}

function powerModuleReason(role: string, supplyV: number): string {
  if (role === 'usbc') return 'Brings 5 V power in from a USB-C cable through a fuse.';
  if (role === 'boost') return 'Charges a rechargeable battery and puts out steady 5 V power through a fuse.';
  if (role === 'charger') return 'Charges a rechargeable lithium battery safely from 5 V USB power.';
  if (role === 'coin') return 'Holds a 3 V coin battery with a built-in power switch for small lights.';
  if (role === 'boost-5v') return 'Steps lower battery power up to steady 5 V.';
  if (role === 'buck-5v') return 'Steps higher DC power down to steady 5 V.';
  if (role === 'powerswitch') return 'Push-button switch that turns power to the whole circuit on and off.';
  return `Supplies ${supplyV} V power safely through a fuse.`;
}

/** Returns honest wiring status for any catalog part. Never guesses unknown legs. */
export function inspectPartWiring(id: string, kind: string, meta: PartMeta): PartWiringInfo {
  const name = meta.name ?? id;
  const pinNames = meta.pins.map(([n]) => n);

  if (UNPROVEN_PARTS[id]) {
    return {
      id,
      status: 'model-only',
      badge: 'Model only',
      reason: `Not wired yet: ${UNPROVEN_PARTS[id]}.`,
      family: 'blocked',
      decidePins: [],
    };
  }

  if (isProceduralBox(meta)) {
    return {
      id,
      status: 'model-only',
      badge: 'Model only',
      reason: 'Old placeholder shape kept only for older saved files. Pick a real part instead.',
      family: 'stand-in',
      decidePins: [],
    };
  }

  if (isMainsPart(id, name)) {
    return {
      id,
      status: 'model-only',
      badge: 'Model only',
      reason: 'Plugs into wall mains power — never safe on bare brass wires.',
      family: 'mains-refused',
      decidePins: [],
    };
  }

  // Parts whose legs sit closer than 1.8 mm apart cannot safely take 1 mm bare brass wire without bending.
  const pitch = minPinPitchMm(meta);
  if (pitch < 1.8) {
    const choiceGroup = packageChoicesFor(id);
    return {
      id,
      status: 'decide',
      badge: choiceGroup ? 'Choose your part' : 'Legs too close',
      reason: choiceGroup
        ? choiceGroup.question
        : `Legs sit only ${pitch.toFixed(2)} mm apart — too close for 1 mm bare brass wire without bending them apart first.`,
      family: 'tight-pitch',
      decidePins: pinNames,
      ...(choiceGroup ? { choices: choiceGroup.choices } : {}),
    };
  }

  // 0. Datasheet-verified named discrete parts & classic DIP chips (transistors, MOSFETs, regulators, sensors, ICs).
  const named = NAMED_PART_BY_ID[id];
  if (named) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: named.purpose,
      family: named.wiringFamily,
      decidePins: [],
      isBoard: named.isBoard,
      needsBoard: named.needsBoard,
      worksAlone: named.worksAlone,
      minGpio: named.minGpio,
      minAdc: named.minAdc,
      supplyV: named.supplyV,
      drawMa: named.drawMa,
      source: named.source,
    };
  }

  // 1. Microcontroller boards
  const board = BOARD_PROFILES[id];
  if (board) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: `Controller board with ${board.gpioPins.length} control pins and ${board.adcPins.length} analog inputs (${board.logicV} V).`,
      family: 'board',
      decidePins: [],
      isBoard: true,
      needsBoard: false,
      worksAlone: true,
      supplyV: 5,
      drawMa: 40,
      source: board.source,
    };
  }

  // 2. Displays (verified OLED / TFT / e-Ink / alphanumeric / NeoPixel / LCD1602 / 7-segment)
  const display = DISPLAY_TABLE[id];
  if (display) {
    const minGpio =
      display.interface === 'neopixel'
        ? 1
        : display.interface === 'i2c'
          ? 2
          : display.interface === 'hd44780'
            ? 6
            : display.interface === '7seg-1digit'
              ? 7
              : display.interface === '7seg-4digit'
                ? 12
                : 5;
    const reason =
      display.interface === 'neopixel'
        ? 'Color LED display wired with one control wire through a protection resistor.'
        : display.interface === 'i2c'
          ? 'Screen or light grid wired over two shared data wires plus power and ground.'
          : display.interface === 'hd44780'
            ? 'Two-line text screen wired with six control wires plus contrast and backlight resistors.'
            : display.interface === '7seg-1digit'
              ? 'Single-digit number display wired with seven segment wires and a current-limiting resistor.'
              : display.interface === '7seg-4digit'
                ? 'Four-digit number display wired across twelve board wires to light each digit in turn.'
                : 'Color or e-Ink screen wired over fast serial display wires to your board.';
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason,
      family: `display-${display.interface}`,
      decidePins: [],
      needsBoard: true,
      minGpio,
      supplyV: display.supplyV,
      drawMa: display.drawMa,
      i2cAddress: display.i2cAddress,
      source: display.source,
    };
  }

  // 3. Sensors
  const sensor = SENSOR_TABLE[id];
  if (sensor) {
    const reason =
      sensor.interface === 'i2c'
        ? 'Sensor wired over two shared data wires with pull-up resistors to your board.'
        : sensor.interface === 'onewire'
          ? 'Digital sensor wired with one data wire and a pull-up resistor to your board.'
          : sensor.interface === 'joystick'
            ? 'Thumbstick wired to two analog inputs for X/Y tilt and one input for the click button.'
            : sensor.interface === 'ultrasonic'
              ? 'Ultrasonic distance sensor on 5 V with a protection resistor on the echo return wire.'
              : sensor.interface === 'analog-divider'
                ? 'Light or heat sensor wired with a 10k resistor to an analog input on your board.'
                : sensor.interface === 'digital'
                  ? 'Digital sensor wired straight to one input pin on your board.'
                  : 'Digital microphone wired over three sound wires to your board.';
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason,
      family: sensor.interface === 'analog-divider' ? 'sensor-divider' : `sensor-${sensor.interface}`,
      decidePins: [],
      needsBoard: true,
      minGpio: sensor.interface === 'i2s' ? 3 : sensor.interface === 'i2c' || sensor.interface === 'ultrasonic' ? 2 : sensor.interface === 'analog-divider' ? 0 : 1,
      minAdc: sensor.interface === 'joystick' ? 2 : sensor.interface === 'analog-divider' ? 1 : 0,
      supplyV: sensor.supplyV,
      drawMa: sensor.drawMa,
      i2cAddress: sensor.i2cAddress,
      source: sensor.source,
    };
  }

  // 3b. Audio amplifiers, DACs & sound boards
  const audio = AUDIO_TABLE[id];
  if (audio) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason:
        audio.interface === 'i2s'
          ? 'Digital sound amplifier wired over three audio wires to your board.'
          : audio.interface === 'analog-amp'
            ? 'Speaker amplifier that boosts a sound signal from your board.'
            : 'Sound-effects board triggered by a wire from your board.',
      family: `audio-${audio.interface}`,
      decidePins: [],
      needsBoard: true,
      minGpio: audio.interface === 'i2s' ? (audio.pins.sda ? 5 : 3) : 1,
      supplyV: audio.supplyV,
      drawMa: audio.drawMa,
      i2cAddress: audio.i2cAddress,
      source: audio.source,
    };
  }

  // 3c. Motor, stepper, solenoid & MOSFET drivers
  const driver = DRIVER_TABLE[id];
  if (driver) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason:
        driver.interface === 'stepper'
          ? 'Drives a stepper motor on 5 V from step and direction wires on your board.'
          : driver.interface === 'hbridge'
            ? 'Drives a DC motor forward and backward on 5 V from two board wires.'
            : driver.interface === 'i2c'
              ? 'Drives motors, servos, or coils over two shared data wires from your board.'
              : 'Power switch board driven by one wire from your board.',
      family: `driver-${driver.interface}`,
      decidePins: [],
      needsBoard: true,
      minGpio: driver.interface === 'mosfet' ? 1 : 2,
      supplyV: driver.motorV ?? driver.supplyV,
      drawMa: driver.drawMa,
      i2cAddress: driver.i2cAddress,
      source: driver.source,
    };
  }

  // 3d. Verified modules
  const mod = MODULE_TABLE[id];
  if (mod) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason:
        mod.interface === 'i2c'
          ? 'Add-on board wired over two shared data wires with pull-up resistors.'
          : mod.interface === 'spi'
            ? 'Fast add-on board wired over serial data wires to your board.'
            : mod.interface === 'nav-encoder'
              ? 'Click wheel and five-way pad wired to seven input pins on your board.'
              : mod.interface === 'neokey'
                ? 'Lighted mechanical key wired to two pins on your board.'
                : 'Drives colorful LED strips from one control wire through a protection resistor.',
      family: `module-${mod.interface}`,
      decidePins: [],
      needsBoard: true,
      minGpio:
        mod.interface === 'nav-encoder'
          ? 7
          : mod.interface === 'spi'
            ? 5
            : mod.interface === 'neokey' || mod.interface === 'i2c'
              ? 2
              : 1,
      supplyV: mod.supplyV,
      drawMa: mod.drawMa,
      i2cAddress: mod.i2cAddress,
      source: mod.source,
    };
  }

  // 3e. Verified power breakouts
  const pwrMod = POWER_MODULE_TABLE[id];
  if (pwrMod) {
    const fam =
      pwrMod.role === 'usbc'
        ? 'power-usbc'
        : pwrMod.role === 'boost'
          ? 'power-boost'
          : pwrMod.role === 'charger'
            ? 'power-charger'
            : pwrMod.role === 'coin'
              ? 'battery-coin'
              : `power-${pwrMod.role}`;
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: powerModuleReason(pwrMod.role, pwrMod.supplyV),
      family: fam,
      decidePins: [],
      worksAlone: true,
      supplyV: pwrMod.supplyV,
      drawMa: 0,
      source: pwrMod.source,
    };
  }

  if (kind === 'display') {
    return {
      id,
      status: 'model-only',
      badge: 'Model only',
      reason: '3D model only — which leg lights each segment is not wired by the app yet.',
      family: 'display-unknown',
      decidePins: [],
    };
  }

  // 4. LEDs
  if (kind === 'led') {
    const hasAk =
      (pinNames.includes('A') && pinNames.includes('K')) ||
      (pinNames.includes('anode') && pinNames.includes('cathode'));
    if (pinNames.length === 2 && hasAk) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Lights up through a 330 ohm protection resistor from a board pin or power supply.',
        family: 'led-2pin',
        decidePins: [],
        worksAlone: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 8,
        source: 'KiCad LED_THT (pin 1 = K cathode, pin 2 = A anode)',
      };
    }
    if (pinNames.length === 4 && ['R', 'K', 'G', 'B'].every(p => pinNames.includes(p))) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Red, green, and blue light wired through three protection resistors to your board.',
        family: 'led-rgb',
        decidePins: [],
        worksAlone: true,
        minGpio: 3,
        supplyV: 3.3,
        drawMa: 18,
        source: 'Kingbright WP154A4SUREQBFZGC datasheet (1=R, 2=K, 3=G, 4=B)',
      };
    }
    const ledChoice = packageChoicesFor(id);
    return {
      id,
      status: 'decide',
      badge: 'Choose your part',
      reason: ledChoice?.question ?? 'Which light do you have? Pick a single-colour LED or the 4-leg RGB LED.',
      family: 'led-3pin',
      decidePins: pinNames,
      ...(ledChoice ? { choices: ledChoice.choices } : {}),
    };
  }

  // 5. Switches
  if (kind === 'switch') {
    if (id === 'mb-rotary-ec11e') {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Turnable knob with a push click, wired to three inputs on your board.',
        family: 'switch-encoder',
        decidePins: [],
        needsBoard: true,
        minGpio: 3,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Alps Alpine EC11E datasheet',
      };
    }
    if (id === 'kc-nidec-copal-sh-7010c') {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Numbered rotary dial wired to four inputs on your board and ground.',
        family: 'switch-bcd',
        decidePins: [],
        needsBoard: true,
        minGpio: 4,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Nidec Copal SH-7010C datasheet',
      };
    }
    if (meta.joined && meta.joined.length === 2 && pinNames.length === 4) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Momentary push button wired between a board input and ground (or inline on a light).',
        family: 'switch-tactile',
        decidePins: [],
        worksAlone: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Standard 4-leg tactile push button (two joined pairs)',
      };
    }
    if (pinNames.length === 3 && pinNames.join(',') === '1,2,3') {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Two-position switch wired as a board selector or as a main power switch.',
        family: 'switch-spdt',
        decidePins: [],
        worksAlone: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 1,
        source: 'C&K OS102011 / standard 3-leg slide or toggle switch (middle leg common)',
      };
    }
    const dipMatch = /^kc-sw-dip-spstx(\d+)-slide$/.exec(id);
    if (dipMatch) {
      const ways = Number(dipMatch[1]);
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: `Row of ${ways} tiny on/off switches wired between board inputs and ground.`,
        family: 'switch-dip',
        decidePins: [],
        needsBoard: true,
        minGpio: ways,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Standard multi-way DIP switch (opposite legs paired)',
      };
    }
    return {
      id,
      status: 'decide',
      badge: 'Choose your part',
      reason: 'Which switch do you have? Pick Slide switch, Toggle switch, or Push button 6 mm instead.',
      family: 'switch-other',
      decidePins: pinNames,
      choices: ['kc-sw-slide-ck-os102011', 'fc-toggle-spdt', 'kc-sw-push-6mm'],
    };
  }

  // 6. Potentiometers
  if (kind === 'potentiometer' && pinNames.length === 3 && pinNames.includes('2')) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: 'Turnable knob wired across power and ground with the middle leg going to an analog input.',
      family: 'potentiometer',
      decidePins: [],
      needsBoard: true,
      minAdc: 1,
      supplyV: 3.3,
      drawMa: 1,
      source: 'Bourns / standard 3-leg potentiometer (middle leg = wiper)',
    };
  }

  // 7. Buzzers
  if (kind === 'buzzer') {
    const hv = HIGH_VOLTAGE_BUZZERS[id];
    if (hv) {
      return {
        id,
        status: 'decide',
        badge: 'Needs 24 V',
        reason: `Needs ${hv} V power, so a 3.3 V or 5 V board cannot run it directly. Pick a 5 V buzzer instead.`,
        family: 'buzzer-hv',
        decidePins: ['+'],
        choices: ['kc-magneticbuzzer-projec', 'kc-12x9-5rm7-6', 'kc-tdk-ps1240p02bt-d12-2'],
        supplyV: hv,
      };
    }
    if (pinNames.includes('+') && pinNames.includes('-')) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Beeps or plays tones through a protection resistor from a board pin or power supply.',
        family: 'buzzer',
        decidePins: [],
        worksAlone: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 10,
        source: 'Standard 2-leg buzzer (+ and -)',
      };
    }
  }

  // 8. Relays
  if (kind === 'relay') {
    const relay = resolveRelaySpec(id, meta);
    if (relay) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Electrically controlled switch wired with a driver transistor, resistor, and protection diode.',
        family: 'relay-driven',
        decidePins: [],
        needsBoard: true,
        minGpio: 1,
        supplyV: relay.coilV,
        drawMa: relay.coilMa,
        source: relay.source,
      };
    }
    const hasA1 = pinNames.includes('A1');
    return {
      id,
      status: hasA1 ? 'decide' : 'model-only',
      badge: hasA1 ? 'Choose your part' : 'Model only',
      reason: hasA1
        ? 'Two-coil latching relay is not wired yet. Pick the 5 V relay SRD-05VDC instead.'
        : '3D model only — coil and switch legs are not wired by the app yet.',
      family: 'relay-other',
      decidePins: hasA1 ? ['A1', 'A2', 'B1', 'B2'] : [],
      ...(hasA1 ? { choices: ['kc-srd-05vdc-relay'] } : {}),
    };
  }

  // 9. Motors (DC motor through low-side driver / 1803BK PWM speed board + series current limiter)
  if (kind === 'motor' && (id === 'af-711-dc-toy-motor' || id === 'n20-gearmotor')) {
    const isGeared = id === 'n20-gearmotor';
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: isGeared
        ? 'N20 micro metal gearmotor (Pololu LP 6V) driven through an 1803BK PWM speed board or low-side MOSFET and series current limiter on 5 V.'
        : 'Small spinning motor on 5 V, wired with a power switch transistor and protection diode.',
      family: 'motor-dc',
      decidePins: [],
      worksAlone: true,
      minGpio: 1,
      supplyV: 5,
      drawMa: isGeared ? 80 : 200,
      source: isGeared
        ? 'Pololu Micro Metal Gearmotor LP 6V (12x10x35.8 mm, 3 mm D-shaft, tab_a/tab_b reversible, 360 mA stall @ 6 V, 300 mA @ 5 V; own STEP model)'
        : 'Adafruit 711 DC toy motor',
    };
  }
  if (kind === 'motor' && id === 'af-1143-micro-servo') {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: 'Position-controlled motor on 5 V, wired with a 3-pin plug header and a signal wire.',
      family: 'motor-servo',
      decidePins: [],
      needsBoard: true,
      minGpio: 1,
      supplyV: 5,
      drawMa: 200,
      source: 'Adafruit 1143 micro servo',
    };
  }
  if (kind === 'motor' && id === 'af-858-stepper-5v') {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: '5 V stepper motor driven cleanly through a ULN2003 chip and 5-pin plug from four board wires.',
      family: 'motor-stepper-28byj',
      decidePins: [],
      needsBoard: true,
      minGpio: 4,
      supplyV: 5,
      drawMa: 240,
      source: 'Adafruit 858 / 28BYJ-48 5 V stepper motor',
    };
  }

  // 9b. 1803BK PWM DC motor speed controller board (rev 2, 32x32 mm, 2.2-15 V, 2 A)
  if (id === 'pwm-speed-board-1803bk') {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: '1803BK PWM DC motor speed controller (2.2-15 V, switch in knob, 4 screw terminals Power-/Power+/Motor+/Motor-). Check the labels printed under your board before you solder.',
      family: 'motor-speed-board',
      decidePins: [],
      worksAlone: true,
      minGpio: 0,
      supplyV: 5,
      drawMa: 10,
      source: 'own 1803BK rev 2 model (32x32 mm, KiCad packages3D, Alps RK097 drawing, a real board; under 2.2 V not supported)',
    };
  }

  // 9c. 54 mm LED filament stick has null current ceiling in led_filament.json -> not offered to users
  if (id === 'led-filament-54mm') {
    return {
      id,
      status: 'model-only',
      badge: 'Not offered (current unknown)',
      reason: '54 mm LED filament stick has no confirmed current rating from sellers (null in led_filament.json), so it is not offered.',
      family: 'led-unrated',
      decidePins: [],
      worksAlone: false,
      minGpio: 0,
      supplyV: 3,
      drawMa: 0,
      source: 'own led_filament.json (54 mm: maxCurrentmA is null)',
    };
  }

  // 10. Capacitors
  if (kind === 'capacitor' && pinNames.length === 2) {
    const elec = isElectrolytic(id, meta);
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: elec
        ? 'Smooths out power dips: plus leg to power, minus leg to ground.'
        : 'Smooths out power noise across the plus wire and ground.',
      family: elec ? 'cap-electrolytic' : 'cap-ceramic',
      decidePins: [],
      worksAlone: true,
      supplyV: 3.3,
      drawMa: 0,
      source: elec ? 'Standard polarized radial electrolytic capacitor (+ / -)' : 'Standard non-polarized capacitor',
    };
  }

  // 11. Resistors
  if (kind === 'resistor') {
    if (pinNames.length === 2) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Limits current for a light or acts as a pull-up resistor wherever your circuit needs one.',
        family: 'resistor-2pin',
        decidePins: [],
        worksAlone: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Standard 2-leg resistor',
      };
    }
    if (/^kc-r-array-sip(\d+)$/.test(id)) {
      const n = pinNames.length - 1;
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: `Row of ${n} pull-up resistors sharing one common power leg.`,
        family: 'resistor-sip',
        decidePins: [],
        needsBoard: true,
        minGpio: n,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Common-bus SIP resistor strip (leg 1 = common)',
      };
    }
  }

  // 12. Diodes
  if (kind === 'diode' && pinNames.length === 2 && pinNames.includes('K') && pinNames.includes('A')) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: 'Lets power flow one way to guard motors, relays, and power inputs against spikes.',
      family: 'diode-2pin',
      decidePins: [],
      worksAlone: true,
      supplyV: 3.3,
      drawMa: 0,
      source: 'Standard 2-leg diode (banded end = cathode K, other end = anode A)',
    };
  }

  // 13. Generic blank transistor/regulator bodies -> NEVER offered in picker; ask "Which one do you have?" in shelf.
  if (kind === 'transistor') {
    const choiceGroup = packageChoicesFor(id);
    if (id === 'kc-to-220-2-vertical') {
      return {
        id,
        status: 'model-only',
        badge: 'Model only',
        reason: 'Blank 2-leg body — pick a named diode like 1N4007 or 1N5822 instead.',
        family: 'blank-body',
        decidePins: [],
        choices: ['kc-1n4007', 'kc-1n5819', 'kc-1n5822'],
      };
    }
    return {
      id,
      status: 'decide',
      badge: 'Choose your part',
      reason: choiceGroup?.question ?? 'Which part do you have? Pick the real part name printed on the front.',
      family: 'transistor-generic',
      decidePins: pinNames,
      ...(choiceGroup ? { choices: choiceGroup.choices } : {}),
    };
  }

  // 14. Fuse holders
  if (kind === 'fuse' && pinNames.includes('1') && pinNames.includes('2')) {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: 'Safety fuse placed right at the power input before any bare brass wires.',
      family: 'fuse',
      decidePins: [],
      worksAlone: true,
      supplyV: 5,
      drawMa: 0,
      source: 'Standard inline fuse holder',
    };
  }

  // 15. Power modules & converters
  if (kind === 'power') {
    if (id === 'af-4090-usbc-breakout') {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Brings 5 V power in from a USB-C cable through a fuse.',
        family: 'power-usbc',
        decidePins: [],
        worksAlone: true,
        supplyV: 5,
        drawMa: 0,
        source: 'Adafruit 4090 USB-C Downstream Breakout',
      };
    }
    if (id === 'af-2465-powerboost-1000c' || id === 'charger') {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'LiPo charger and 5 V boost breakout (needs external fuses before bare brass; takes battery holder on BAT/GND).',
        family: 'power-boost',
        decidePins: [],
        worksAlone: true,
        supplyV: 5,
        drawMa: 0,
        source: 'Adafruit 2465 PowerBoost 1000C',
      };
    }
    if (id === 'af-4410-microlipo-usbc' || id === 'af-1904-microlipo-usb') {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Charges a lithium battery safely from a 5 V USB cable.',
        family: 'power-charger',
        decidePins: [],
        worksAlone: true,
        supplyV: 5,
        drawMa: 0,
        source: 'Adafruit MicroLipo charger',
      };
    }
    if (DCDC_78XX_IDS.has(id)) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'High-efficiency 3-leg converter that steps higher DC voltage down to steady 5 V.',
        family: 'power-dcdc-78xx',
        decidePins: [],
        worksAlone: true,
        supplyV: 5,
        drawMa: 5,
        source: 'Murata OKI-78SR / RECOM R-78 / TRACO TSR-1 datasheet',
      };
    }
    return {
      id,
      status: 'model-only',
      badge: 'Model only',
      reason: 'Industrial power brick — not wired by the app yet. Pick 5 V regulator 7805 or a 5 V buck instead.',
      family: 'power-brick',
      decidePins: [],
      choices: ['kc-7805', 'kc-lm317', 'kc-dcdc-murata-oki-78sr'],
    };
  }

  // 16. Battery holders & factory-tabbed 18650 cells (never wire a bare flat-top cell outside a holder)
  if (kind === 'battery') {
    if (id === 'cell18650-bare') {
      return {
        id,
        status: 'model-only',
        badge: 'Model only',
        reason: 'Bare 18650 cell has no solder holes — for holders only, never solder on the bare can.',
        family: 'battery-bare-cell',
        decidePins: [],
      };
    }
    const bat = BATTERY_TABLE[id];
    if (bat) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: bat.needsProtectedBoard
          ? '18650 holder wired safely through a fuse and protection charger board — never bare.'
          : bat.chemistry === 'coin'
            ? '3 V coin battery holder for small lights and tiny standalone circuits.'
            : `${bat.voltageV} V battery holder wired safely through a fuse.`,
        family: `battery-${bat.chemistry}`,
        decidePins: [],
        worksAlone: true,
        supplyV: bat.voltageV,
        drawMa: 0,
        source: bat.source,
      };
    }
    return {
      id,
      status: 'model-only',
      badge: 'Model only',
      reason: 'Single battery clip needs a matching second clip. Pick a complete battery holder instead.',
      family: 'battery-clip',
      decidePins: [],
    };
  }

  // 17. Connectors & screw terminals (generic bare pin headers/sockets stay out of the picker)
  if (kind === 'connector') {
    if (isGenericPinHeader(id)) {
      return {
        id,
        status: 'model-only',
        badge: 'Model only',
        reason: 'Bare row of pins with no fixed job. Pick a screw terminal or plug, or let the app add a header for a servo or stepper.',
        family: 'generic-header',
        decidePins: [],
        choices: ['kc-phoenix-mkds-1-5-2-5', 'kc-phoenix-mkds-1-5-3-5', 'kc-jst-xh-b2b-xh-a-1x02'],
      };
    }
    if (pinNames.includes('T') && pinNames.includes('R') && pinNames.includes('S')) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Headphone audio jack wired through a protection resistor to a board sound wire.',
        family: 'connector-audio-jack',
        decidePins: [],
        needsBoard: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 5,
        source: 'CUI SJ1-352xN 3.5 mm audio jack datasheet',
      };
    }
    if (/^kc-sma-/.test(id) && pinNames.includes('1') && pinNames.includes('2')) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: 'Antenna plug with centre wire to a board signal pin and outer shield to ground.',
        family: 'connector-sma',
        decidePins: [],
        needsBoard: true,
        minGpio: 1,
        supplyV: 3.3,
        drawMa: 1,
        source: 'Standard SMA coaxial connector',
      };
    }
    const pinCount = pinNames.length;
    if (pinCount >= 2) {
      return {
        id,
        status: 'works',
        badge: 'Ready to wire',
        reason: pinCount === 2
          ? '2-wire plug for bringing power in or sending a signal out.'
          : `${pinCount}-wire plug bringing out ground, power, and ${Math.max(0, pinCount - 2)} signal wires.`,
        family: 'connector-header',
        decidePins: [],
        worksAlone: pinCount === 2,
        needsBoard: pinCount > 2,
        minGpio: Math.max(0, pinCount - 3),
        supplyV: 3.3,
        drawMa: 0,
        source: 'JST-XH wire plug',
      };
    }
  }

  if (kind === 'terminal' && pinNames.length >= 2) {
    const pinCount = pinNames.length;
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: pinCount === 2
        ? '2-screw wire block for power input (through a fuse) or a two-wire output.'
        : `${pinCount}-screw wire block bringing out ground, power, and ${pinCount - 2} signal wires.`,
      family: 'terminal',
      decidePins: [],
      worksAlone: pinCount === 2,
      needsBoard: pinCount > 2,
      minGpio: Math.max(0, pinCount - 2),
      supplyV: 3.3,
      drawMa: 0,
      source: 'Phoenix Contact screw terminal block',
    };
  }

  // 18. MAX7219 LED driver
  if (id === 'kc-max7219') {
    return {
      id,
      status: 'works',
      badge: 'Ready to wire',
      reason: 'Drives up to 64 LEDs or 8 number digits from three board wires and one 10k resistor.',
      family: 'ic-max7219',
      decidePins: [],
      needsBoard: true,
      minGpio: 3,
      supplyV: 5,
      drawMa: 40,
      source: 'Maxim / Analog Devices — MAX7219 Serially Interfaced 8-Digit LED Display Drivers',
    };
  }

  // 19. Blank DIP bodies, empty sockets, bare crystals -> never offered in picker; ask "Which one do you have?" where helpful.
  const dipChoice = packageChoicesFor(id);
  return {
    id,
    status: 'model-only',
    badge: dipChoice ? 'Choose your part' : 'Model only',
    reason: dipChoice
      ? dipChoice.question
      : kind === 'ic' || kind === 'socket'
        ? 'Empty chip body with no chip chosen yet — pick a named chip like NE555, LM358, or 74HC595.'
        : kind === 'crystal'
          ? 'Bare timing crystal — needs a specific chip clock circuit and is not wired by the app yet.'
          : '3D model only — not wired by the app yet.',
    family: 'model-only',
    decidePins: [],
    ...(dipChoice ? { choices: dipChoice.choices } : {}),
  };
}

export function classifyCatalog(catalog: Pick<PartsCatalog, 'entries'>): CatalogWiringSummary {
  const byId: Record<string, PartWiringInfo> = {};
  let works = 0;
  let decide = 0;
  let modelOnly = 0;
  for (const entry of catalog.entries) {
    const info = inspectPartWiring(entry.id, entry.kind, entry.meta);
    byId[entry.id] = info;
    if (info.status === 'works') works++;
    else if (info.status === 'decide') decide++;
    else modelOnly++;
  }
  return {
    byId,
    counts: { works, decide, modelOnly, total: catalog.entries.length },
  };
}

export function inspectEntry(entry: CatalogEntry): PartWiringInfo {
  return inspectPartWiring(entry.id, entry.kind, entry.meta);
}
