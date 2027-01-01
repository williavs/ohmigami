// Generates a small MicroPython program (main.py) for any circuit containing a Raspberry Pi Pico,
// reading the exact GPIO pin assignments straight from spec.nets so the code always matches the wiring.
import { APP_NAME } from '../../brand.ts';
import type { Spec, SpecPart } from '../../types.ts';
import type { GeneratedProgram } from '../types.ts';

export const MICROPYTHON_DISCLAIMER =
  'This MicroPython program was generated from the circuit pins and was NOT run on a real board. Check the pin numbers before powering up.';

const PICO_TYPES = new Set(['pico', 'kc-pico-2-w']);
const BUTTON_TYPES = new Set(['kc-sw-push-6mm', 'kc-sw-push-12mm-wuerth-4', 'button']);
const BUZZER_TYPES = new Set(['kc-12x9-5rm7-6', 'kc-tdk-ps1240p02bt-d12-2', 'speaker']);
const ENCODER_TYPES = new Set(['mb-rotary-ec11e', 'ky040']);
const POT_TYPES = new Set(['kc-bourns-3386w-horizont', 'pot']);
const MOSFET_TYPES = new Set(['kc-to-220-3-vertical', 'kc-to-220f-3-vertical', 'npn']);
const SERVO_HEADER_TYPES = new Set(['kc-1x03-p2-54mm-vertical']);
const OLED_TYPES = new Set(['af-938-oled-128x64', 'kc-adafruit-ssd1306']);
const I2C_OLED_TYPES = new Set(['af-4440-oled-0-91']);
const NEOPIXEL_TYPES = new Set(['af-5646-neopixel-5x5']);
const MIC_TYPES = new Set(['af-6049-i2s-mic', 'inmp441']);
const TFT_TYPES = new Set(['st7789', 'af-2090-tft-2-8']);

type PicoDeviceMap = {
  picoId: string;
  leds: { gpio: number; label: string }[];
  buttons: { gpio: number; partId: string }[];
  buzzers: { gpio: number; partId: string }[];
  encoders: { partId: string; a?: number; b?: number; sw?: number }[];
  pots: { adcGpio: number; partId: string }[];
  motorPwmGpio?: number;
  servoPwmGpio?: number;
  neopixelGpio?: number;
  i2cOled?: { partId: string; sda?: number; scl?: number };
  mic?: { partId: string; bclk?: number; ws?: number; dout?: number };
  oled?: { partId: string; sck?: number; mosi?: number; cs?: number; dc?: number; rst?: number };
  tft?: { partId: string; sck?: number; mosi?: number; cs?: number; dc?: number; rst?: number };
};

function parseGpio(pinName: string): number | null {
  const match = pinName.match(/^GP(\d+)$/);
  return match ? Number(match[1]) : null;
}

/** Traces all parts connected to a Pico GPIO, stepping through one series resistor when present. */
function tracePicoDevices(spec: Spec, pico: SpecPart): PicoDeviceMap {
  const partById = new Map(spec.parts.map(part => [part.id, part]));
  const netsByPartPin = new Map<string, typeof spec.nets[number]>();
  for (const net of spec.nets) {
    for (const [partId, pinName] of net.pins) {
      netsByPartPin.set(`${partId}\0${pinName}`, net);
    }
  }

  const map: PicoDeviceMap = {
    picoId: pico.id,
    leds: [],
    buttons: [],
    buzzers: [],
    encoders: [],
    pots: [],
  };
  const encoderById = new Map<string, { partId: string; a?: number; b?: number; sw?: number }>();

  const recordTarget = (gpio: number, target: SpecPart, targetPin: string) => {
    if (target.type === 'led' || target.type.startsWith('kc-led-')) {
      if (!map.leds.some(entry => entry.gpio === gpio)) {
        map.leds.push({ gpio, label: target.label ?? target.id });
      }
      return;
    }
    if (BUTTON_TYPES.has(target.type)) {
      if (!map.buttons.some(entry => entry.gpio === gpio)) {
        map.buttons.push({ gpio, partId: target.id });
      }
      return;
    }
    if (BUZZER_TYPES.has(target.type)) {
      if (!map.buzzers.some(entry => entry.gpio === gpio)) {
        map.buzzers.push({ gpio, partId: target.id });
      }
      return;
    }
    if (ENCODER_TYPES.has(target.type)) {
      let enc = encoderById.get(target.id);
      if (!enc) {
        enc = { partId: target.id };
        encoderById.set(target.id, enc);
        map.encoders.push(enc);
      }
      if (targetPin === 'A' || targetPin === 'CLK') enc.a = gpio;
      else if (targetPin === 'B' || targetPin === 'DT') enc.b = gpio;
      else if (targetPin === 'S1' || targetPin === 'SW') enc.sw = gpio;
      return;
    }
    if (I2C_OLED_TYPES.has(target.type)) {
      map.i2cOled ??= { partId: target.id };
      if (targetPin === 'SDA') map.i2cOled.sda = gpio;
      else if (targetPin === 'SCL') map.i2cOled.scl = gpio;
      return;
    }
    if (NEOPIXEL_TYPES.has(target.type) && targetPin === 'DIN') {
      map.neopixelGpio ??= gpio;
      return;
    }
    if (MIC_TYPES.has(target.type)) {
      map.mic ??= { partId: target.id };
      if (targetPin === 'BCLK' || targetPin === 'SCK') map.mic.bclk = gpio;
      else if (targetPin === 'WS') map.mic.ws = gpio;
      else if (targetPin === 'DOUT' || targetPin === 'SD') map.mic.dout = gpio;
      return;
    }
    if (OLED_TYPES.has(target.type)) {
      map.oled ??= { partId: target.id };
      if (targetPin === 'CLK') map.oled.sck = gpio;
      else if (targetPin === 'DATA') map.oled.mosi = gpio;
      else if (targetPin === 'CS') map.oled.cs = gpio;
      else if (targetPin === 'DC') map.oled.dc = gpio;
      else if (targetPin === 'RST') map.oled.rst = gpio;
      return;
    }
    if (POT_TYPES.has(target.type) && (targetPin === '2' || targetPin === 'wiper') && gpio >= 26 && gpio <= 28) {
      if (!map.pots.some(p => p.adcGpio === gpio)) map.pots.push({ adcGpio: gpio, partId: target.id });
      return;
    }
    if (SERVO_HEADER_TYPES.has(target.type) && targetPin === '3') {
      map.servoPwmGpio ??= gpio;
      return;
    }
    if (MOSFET_TYPES.has(target.type) && (targetPin === '1' || targetPin === 'B')) {
      map.motorPwmGpio ??= gpio;
      return;
    }
    if (TFT_TYPES.has(target.type)) {
      map.tft ??= { partId: target.id };
      if (targetPin === 'SCK' || targetPin === 'CLK') map.tft.sck = gpio;
      else if (targetPin === 'MOSI') map.tft.mosi = gpio;
      else if (targetPin === 'TFT_CS' || targetPin === 'CS') map.tft.cs = gpio;
      else if (targetPin === 'DC') map.tft.dc = gpio;
      else if (targetPin === 'RST') map.tft.rst = gpio;
    }
  };

  for (const net of spec.nets) {
    const picoPins = net.pins.filter(([id]) => id === pico.id);
    for (const [, pinName] of picoPins) {
      const gpio = parseGpio(pinName);
      if (gpio === null) continue;
      for (const [otherId, otherPin] of net.pins) {
        if (otherId === pico.id) continue;
        const other = partById.get(otherId);
        if (!other) continue;
        if (other.type === 'resistor' || other.type.startsWith('kc-r-')) {
          const farPin = otherPin === 'Pin 0' ? 'Pin 1' : otherPin === 'Pin 1' ? 'Pin 0' : otherPin === '1' ? '2' : '1';
          const farNet = netsByPartPin.get(`${otherId}\0${farPin}`);
          if (!farNet) continue;
          for (const [farId, farTargetPin] of farNet.pins) {
            if (farId === otherId) continue;
            const farPart = partById.get(farId);
            if (farPart) recordTarget(gpio, farPart, farTargetPin);
          }
        } else {
          recordTarget(gpio, other, otherPin);
        }
      }
    }
  }

  map.leds.sort((a, b) => a.gpio - b.gpio);
  map.buttons.sort((a, b) => a.gpio - b.gpio);
  map.buzzers.sort((a, b) => a.gpio - b.gpio);
  return map;
}

function buildKnobDimmerScript(title: string, map: PicoDeviceMap): string {
  const enc = map.encoders[0];
  const ledPins = map.leds.map(led => led.gpio).join(', ');
  const ledComment = map.leds.map(led => `GP${led.gpio} (${led.label})`).join(', ');
  return [
    `# ${title} — MicroPython for Raspberry Pi Pico`,
    '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
    `# Encoder: A=GP${enc.a}, B=GP${enc.b}${enc.sw !== undefined ? `, push=GP${enc.sw}` : ''}; LEDs: ${ledComment}`,
    'from machine import Pin, PWM',
    'import time',
    '',
    `LED_PINS = [${ledPins}]`,
    'leds = [PWM(Pin(p)) for p in LED_PINS]',
    'for led in leds:',
    '    led.freq(1000)',
    '',
    `enc_a = Pin(${enc.a}, Pin.IN, Pin.PULL_UP)`,
    `enc_b = Pin(${enc.b}, Pin.IN, Pin.PULL_UP)`,
    ...(enc.sw !== undefined ? [`enc_sw = Pin(${enc.sw}, Pin.IN, Pin.PULL_UP)`] : []),
    '',
    'brightness = 32768  # 0..65535',
    'on = True',
    'last_a = enc_a.value()',
    ...(enc.sw !== undefined ? ['last_sw = enc_sw.value()'] : []),
    '',
    'def apply():',
    '    duty = brightness if on else 0',
    '    for led in leds:',
    '        led.duty_u16(duty)',
    '',
    'apply()',
    'while True:',
    '    a = enc_a.value()',
    '    if a != last_a:',
    '        if a == 0:',
    '            step = 4096 if enc_b.value() != a else -4096',
    '            brightness = max(0, min(65535, brightness + step))',
    '            on = True',
    '            apply()',
    '        last_a = a',
    ...(enc.sw !== undefined
      ? [
          '    sw = enc_sw.value()',
          '    if sw == 0 and last_sw == 1:',
          '        on = not on',
          '        apply()',
          '        time.sleep_ms(30)',
          '    last_sw = sw',
        ]
      : []),
    '    time.sleep_ms(2)',
    '',
  ].join('\n');
}

function buildButtonLedsScript(title: string, map: PicoDeviceMap): string {
  const btn = map.buttons[0].gpio;
  const ledPins = map.leds.map(led => led.gpio).join(', ');
  const ledComment = map.leds.map(led => `GP${led.gpio} (${led.label})`).join(', ');
  return [
    `# ${title} — MicroPython for Raspberry Pi Pico`,
    '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
    `# Button: GP${btn} (active low, internal pull-up); LEDs: ${ledComment}`,
    'from machine import Pin',
    'import time',
    '',
    `button = Pin(${btn}, Pin.IN, Pin.PULL_UP)`,
    `leds = [Pin(p, Pin.OUT) for p in [${ledPins}]]`,
    'mode = 0',
    'last = 1',
    '',
    'def show(state):',
    '    for i, led in enumerate(leds):',
    '        if state == 0:',
    '            led.value(0)',
    '        elif state == len(leds) + 1:',
    '            led.value(1)',
    '        else:',
    '            led.value(1 if i == state - 1 else 0)',
    '',
    'show(mode)',
    'while True:',
    '    now = button.value()',
    '    if now == 0 and last == 1:',
    '        mode = (mode + 1) % (len(leds) + 2)',
    '        show(mode)',
    '        time.sleep_ms(25)',
    '    last = now',
    '    time.sleep_ms(5)',
    '',
  ].join('\n');
}

function buildBuzzerScript(title: string, map: PicoDeviceMap): string {
  const bz = map.buzzers[0].gpio;
  return [
    `# ${title} — MicroPython for Raspberry Pi Pico`,
    '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
    `# Passive buzzer on GP${bz} (through series resistor to stay under 12 mA per pin).`,
    'from machine import Pin, PWM',
    'import time',
    '',
    `buzzer = PWM(Pin(${bz}))`,
    'NOTES_HZ = [262, 294, 330, 392, 523, 392, 330, 262]',
    '',
    'def play(freq_hz, ms):',
    '    buzzer.freq(freq_hz)',
    '    buzzer.duty_u16(32768)',
    '    time.sleep_ms(ms)',
    '    buzzer.duty_u16(0)',
    '    time.sleep_ms(40)',
    '',
    'while True:',
    '    for hz in NOTES_HZ:',
    '        play(hz, 220)',
    '    time.sleep_ms(800)',
    '',
  ].join('\n');
}

function buildOledScript(title: string, oled: NonNullable<PicoDeviceMap['oled']>): string {
  return [
    `# ${title} — MicroPython for Raspberry Pi Pico`,
    '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
    `# SSD1306 128x64 OLED over 4-wire SPI0: SCK=GP${oled.sck}, MOSI=GP${oled.mosi}, CS=GP${oled.cs}, DC=GP${oled.dc}, RST=GP${oled.rst}`,
    'from machine import Pin, SPI',
    'import framebuf',
    'import time',
    '',
    `spi = SPI(0, baudrate=4_000_000, sck=Pin(${oled.sck}), mosi=Pin(${oled.mosi}))`,
    `cs = Pin(${oled.cs}, Pin.OUT, value=1)`,
    `dc = Pin(${oled.dc}, Pin.OUT, value=0)`,
    `rst = Pin(${oled.rst}, Pin.OUT, value=1)`,
    '',
    'def cmd(value):',
    '    dc.value(0)',
    '    cs.value(0)',
    '    spi.write(bytearray([value]))',
    '    cs.value(1)',
    '',
    'rst.value(0)',
    'time.sleep_ms(10)',
    'rst.value(1)',
    'time.sleep_ms(10)',
    'for c in (0xAE, 0x20, 0x00, 0x40, 0xA1, 0xC8, 0x81, 0xCF, 0xA6, 0x8D, 0x14, 0xAF):',
    '    cmd(c)',
    '',
    'buf = bytearray(128 * 64 // 8)',
    'fb = framebuf.FrameBuffer(buf, 128, 64, framebuf.MONO_VLSB)',
    'fb.fill(0)',
    'fb.rect(0, 0, 128, 64, 1)',
    `fb.text("${APP_NAME}", 20, 20, 1)`,
    'fb.text("SSD1306 OK", 24, 38, 1)',
    '',
    'for c in (0x21, 0, 127, 0x22, 0, 7):',
    '    cmd(c)',
    'dc.value(1)',
    'cs.value(0)',
    'spi.write(buf)',
    'cs.value(1)',
    '',
  ].join('\n');
}

function buildTftScript(title: string, tft: NonNullable<PicoDeviceMap['tft']>): string {
  return [
    `# ${title} — MicroPython for Raspberry Pi Pico`,
    '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
    `# ST7789 240x240 SPI0 display: SCK=GP${tft.sck}, MOSI=GP${tft.mosi}, CS=GP${tft.cs}, DC=GP${tft.dc}, RST=GP${tft.rst}`,
    'from machine import Pin, SPI',
    'import time',
    '',
    `spi = SPI(0, baudrate=20_000_000, polarity=1, phase=1, sck=Pin(${tft.sck}), mosi=Pin(${tft.mosi}))`,
    `cs = Pin(${tft.cs}, Pin.OUT, value=1)`,
    `dc = Pin(${tft.dc}, Pin.OUT, value=0)`,
    `rst = Pin(${tft.rst}, Pin.OUT, value=1)`,
    '',
    'def write_cmd(code, data=b""):',
    '    cs.value(0)',
    '    dc.value(0)',
    '    spi.write(bytearray([code]))',
    '    if data:',
    '        dc.value(1)',
    '        spi.write(data)',
    '    cs.value(1)',
    '',
    'rst.value(0)',
    'time.sleep_ms(50)',
    'rst.value(1)',
    'time.sleep_ms(120)',
    'write_cmd(0x01)  # SWRESET',
    'time.sleep_ms(150)',
    'write_cmd(0x11)  # SLPOUT',
    'time.sleep_ms(120)',
    'write_cmd(0x3A, b"\\x55")  # 16-bit colour',
    'write_cmd(0x21)  # INVON',
    'write_cmd(0x29)  # DISPON',
    '',
  ].join('\n');
}

function buildLedsOnlyScript(title: string, map: PicoDeviceMap): string {
  const ledPins = map.leds.map(led => led.gpio).join(', ');
  const ledComment = map.leds.map(led => `GP${led.gpio} (${led.label})`).join(', ');
  return [
    `# ${title} — MicroPython for Raspberry Pi Pico`,
    '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
    `# LEDs: ${ledComment}`,
    'from machine import Pin',
    'import time',
    '',
    `leds = [Pin(p, Pin.OUT) for p in [${ledPins}]]`,
    '',
    'while True:',
    '    for led in leds:',
    '        led.value(1)',
    '        time.sleep_ms(250)',
    '        led.value(0)',
    '',
  ].join('\n');
}

/**
 * Generates a MicroPython program matching the exact Pico GPIO pins in `spec.nets`.
 * Returns null if the circuit does not contain a Raspberry Pi Pico.
 */
export function microPythonFor(spec: Spec): GeneratedProgram | null {
  const pico = spec.parts.find(part => PICO_TYPES.has(part.type));
  if (!pico) return null;

  const map = tracePicoDevices(spec, pico);
  const title = spec.title ?? 'Pico circuit';
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pico-circuit';

  let code: string;
  if (spec.kinetic?.kind === 'rocket-pad' && map.servoPwmGpio !== undefined) {
    const pwmPin = map.servoPwmGpio;
    const btnPin = map.buttons[0]?.gpio ?? 2;
    const swingDeg = spec.kinetic.swingAngleDeg;
    const cdLeds = map.leds.filter(l => /countdown/i.test(l.label));
    const engLeds = map.leds.filter(l => /engine/i.test(l.label));
    const cdPins = cdLeds.map(l => l.gpio).join(', ');
    const engPins = engLeds.map(l => l.gpio).join(', ');
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      '# Display sculpture only: the rocket is soldered to the launch pad and DOES NOT FLY.',
      `# Start button: GP${btnPin} (active low); Servo PWM: GP${pwmPin} (50 Hz, 5 V >= 1.0 A USB-C supply).`,
      `# Countdown LEDs: [${cdPins}]; Warm engine LEDs under nozzle: [${engPins}].`,
      'from machine import Pin, PWM',
      'import time',
      '',
      `servo = PWM(Pin(${pwmPin}))`,
      'servo.freq(50)',
      `start_btn = Pin(${btnPin}, Pin.IN, Pin.PULL_UP)`,
      `countdown_leds = [Pin(p, Pin.OUT, value=0) for p in [${cdPins}]]`,
      `engine_leds = [Pin(p, Pin.OUT, value=0) for p in [${engPins}]]`,
      '',
      'def angle_to_duty_u16(deg):',
      '    us = 1500 + (deg / 90.0) * 500.0',
      '    return int((us / 20000.0) * 65535)',
      '',
      'def swing_arms(from_deg, to_deg, deg_per_sec=60.0):',
      '    steps = max(1, int(abs(to_deg - from_deg) * 2))',
      '    dt_ms = max(10, int((abs(to_deg - from_deg) / deg_per_sec) * 1000 / steps))',
      '    for i in range(steps + 1):',
      '        cur = from_deg + (to_deg - from_deg) * (i / steps)',
      '        servo.duty_u16(angle_to_duty_u16(cur))',
      '        time.sleep_ms(dt_ms)',
      '',
      'DOCKED_DEG = 0',
      `CLEAR_DEG = -${swingDeg}`,
      'servo.duty_u16(angle_to_duty_u16(DOCKED_DEG))',
      '',
      'while True:',
      '    if start_btn.value() == 0:',
      '        for led in countdown_leds:',
      '            led.value(1)',
      '            time.sleep_ms(900)',
      '        swing_arms(DOCKED_DEG, CLEAR_DEG)  # Retract lattice umbilical arms clear of rocket',
      '        for led in engine_leds:',
      '            led.value(1)',
      '        time.sleep_ms(2400)  # Lit static display under nozzle — rocket does not fly',
      '        for led in engine_leds:',
      '            led.value(0)',
      '        for led in countdown_leds:',
      '            led.value(0)',
      '        swing_arms(CLEAR_DEG, DOCKED_DEG)',
      '    time.sleep_ms(20)',
      '',
    ].join('\n');
  } else if (spec.kinetic?.kind === 'radar' && spec.kinetic.driveMode === 'servo' && map.servoPwmGpio !== undefined) {
    const pwmPin = map.servoPwmGpio;
    const halfDeg = spec.kinetic.sweepHalfAngleDeg;
    const sweepLed = map.leds.find(l => /sweep/i.test(l.label)) ?? map.leds[0];
    const statusLeds = map.leds.filter(l => l !== sweepLed);
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# Adafruit #1143 metal-gear micro servo PWM on GP${pwmPin} (50 Hz); requires 5 V >= 1.0 A USB-C supply.`,
      `# Sweep LED: ${sweepLed ? `GP${sweepLed.gpio}` : 'none'}; Status LEDs: ${statusLeds.map(l => `GP${l.gpio}`).join(', ') || 'none'}.`,
      'from machine import Pin, PWM',
      'import time',
      '',
      `servo = PWM(Pin(${pwmPin}))`,
      'servo.freq(50)',
      ...(sweepLed ? [`sweep_led = Pin(${sweepLed.gpio}, Pin.OUT, value=0)`] : []),
      ...statusLeds.map((l, idx) => `status_led_${idx + 1} = Pin(${l.gpio}, Pin.OUT, value=1)`),
      '',
      'def angle_to_duty_u16(deg):',
      '    us = 1500 + (deg / 90.0) * 500.0',
      '    return int((us / 20000.0) * 65535)',
      '',
      'def sweep_smooth(from_deg, to_deg, deg_per_sec=60.0):',
      '    steps = max(1, int(abs(to_deg - from_deg) * 2))',
      '    dt_ms = max(10, int((abs(to_deg - from_deg) / deg_per_sec) * 1000 / steps))',
      '    for i in range(steps + 1):',
      '        cur = from_deg + (to_deg - from_deg) * (i / steps)',
      '        servo.duty_u16(angle_to_duty_u16(cur))',
      ...(sweepLed ? ['        sweep_led.value(1 if abs(cur) <= 40.0 else 0)'] : []),
      '        time.sleep_ms(dt_ms)',
      '',
      `SWEEP_HALF_DEG = ${halfDeg}`,
      'servo.duty_u16(angle_to_duty_u16(-SWEEP_HALF_DEG))',
      'time.sleep_ms(450)',
      '',
      'while True:',
      '    sweep_smooth(-SWEEP_HALF_DEG, SWEEP_HALF_DEG)',
      '    time.sleep_ms(450)',
      '    sweep_smooth(SWEEP_HALF_DEG, -SWEEP_HALF_DEG)',
      '    time.sleep_ms(450)',
      '',
    ].join('\n');
  } else if (spec.kinetic?.kind === 'radar' && map.motorPwmGpio !== undefined && map.pots.length > 0) {
    const adcPin = map.pots[0].adcGpio;
    const pwmPin = map.motorPwmGpio;
    const sweepLed = map.leds.find(l => /sweep/i.test(l.label)) ?? map.leds[0];
    const statusLeds = map.leds.filter(l => l !== sweepLed);
    const minRunDutyU16 = Math.round(0.50 * 65535);
    const kickDutyU16 = Math.round(0.90 * 65535);
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# Bare 130 DC toy motor (Adafruit #711) on GP${pwmPin} + 12 ohm 2 W ballast + 1N4007 flyback; speed knob on GP${adcPin}.`,
      `# Sweep LED: ${sweepLed ? `GP${sweepLed.gpio}` : 'none'}; Status LEDs: ${statusLeds.map(l => `GP${l.gpio}`).join(', ') || 'none'}.`,
      'from machine import ADC, Pin, PWM',
      'import time',
      '',
      `knob = ADC(Pin(${adcPin}))`,
      `motor = PWM(Pin(${pwmPin}))`,
      'motor.freq(2000)',
      ...(sweepLed ? [`sweep_led = Pin(${sweepLed.gpio}, Pin.OUT, value=0)`] : []),
      ...statusLeds.map((l, idx) => `status_led_${idx + 1} = Pin(${l.gpio}, Pin.OUT, value=1)`),
      `MIN_START_DUTY = ${minRunDutyU16}`,
      `KICK_START_DUTY = ${kickDutyU16}`,
      'KICK_START_MS = 150',
      'current_duty = 0',
      'tick = 0',
      '',
      'while True:',
      '    raw = knob.read_u16()',
      '    if raw < 5000:',
      '        target = 0',
      '    else:',
      '        span = (raw - 5000) / 60535.0',
      '        target = int(MIN_START_DUTY + span * (65535 - MIN_START_DUTY))',
      '    if current_duty == 0 and target > 0:',
      '        motor.duty_u16(KICK_START_DUTY)',
      '        time.sleep_ms(KICK_START_MS)',
      '        current_duty = target',
      '    else:',
      '        step = 1800',
      '        if current_duty < target:',
      '            current_duty = min(target, current_duty + step)',
      '        elif current_duty > target:',
      '            current_duty = max(target, current_duty - step)',
      '    motor.duty_u16(current_duty)',
      ...(sweepLed ? ['    sweep_led.value(1 if (current_duty > 0 and (tick % 80) < 20) else 0)'] : []),
      '    tick += 1',
      '    time.sleep_ms(20)',
      '',
    ].join('\n');
  } else if (map.servoPwmGpio !== undefined) {
    const pwmPin = map.servoPwmGpio;
    const openDeg = spec.kinetic?.kind === 'servo-gate' ? spec.kinetic.openAngleDeg : 36;
    const closedDeg = spec.kinetic?.kind === 'servo-gate' ? spec.kinetic.closedAngleDeg : 0;
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# Adafruit #1143 metal-gear micro servo PWM on GP${pwmPin} (50 Hz); requires 5 V >= 1.0 A USB-C supply.`,
      'from machine import Pin, PWM',
      'import time',
      '',
      `servo = PWM(Pin(${pwmPin}))`,
      'servo.freq(50)  # Standard 20 ms hobby servo frame',
      '',
      'def angle_to_duty_u16(deg):',
      '    # 0 deg = 1.50 ms neutral (4915), +90 deg = 2.00 ms (6553), -90 deg = 1.00 ms (3277)',
      '    us = 1500 + (deg / 90.0) * 500.0',
      '    return int((us / 20000.0) * 65535)',
      '',
      'def move_smooth(from_deg, to_deg, deg_per_sec=60.0):',
      '    steps = max(1, int(abs(to_deg - from_deg) * 2))',
      '    dt_ms = max(10, int((abs(to_deg - from_deg) / deg_per_sec) * 1000 / steps))',
      '    for i in range(steps + 1):',
      '        cur = from_deg + (to_deg - from_deg) * (i / steps)',
      '        servo.duty_u16(angle_to_duty_u16(cur))',
      '        time.sleep_ms(dt_ms)',
      '',
      `OPEN_DEG = ${openDeg}`,
      `CLOSED_DEG = ${closedDeg}`,
      'servo.duty_u16(angle_to_duty_u16(OPEN_DEG))',
      'time.sleep_ms(600)',
      '',
      'while True:',
      '    move_smooth(OPEN_DEG, CLOSED_DEG)  # Tip wire gate down to close bare brass contact',
      '    time.sleep_ms(900)',
      '    move_smooth(CLOSED_DEG, OPEN_DEG)  # Lift wire gate back open',
      '    time.sleep_ms(700)',
      '',
    ].join('\n');
  } else if (spec.kinetic && spec.parts.some(p => p.type === 'pwm-speed-board-1803bk')) {
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      '# Motor speed is handled directly by the 1803BK PWM speed board (2.2-15 V, knob + switch).',
      '# Onboard status LED heartbeat on the Pico.',
      'from machine import Pin',
      'import time',
      '',
      'led = Pin("LED", Pin.OUT)',
      'while True:',
      '    led.toggle()',
      '    time.sleep_ms(500)',
      '',
    ].join('\n');
  } else if (map.motorPwmGpio !== undefined && map.pots.length > 0) {
    const adcPin = map.pots[0].adcGpio;
    const pwmPin = map.motorPwmGpio;
    const minRunDutyFrac = 0.50;
    const minRunDutyU16 = Math.round(minRunDutyFrac * 65535);
    const kickDutyU16 = Math.round(0.90 * 65535);
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# Bare 130 DC toy motor (Adafruit #711) via logic MOSFET on GP${pwmPin} + 12 ohm 2 W ballast + 1N4007 flyback.`,
      `# Speed knob wiper: GP${adcPin} (ADC). Cold start without kick needs >= 67% duty; 150 ms 90% kick-start lets it run down to 50% duty.`,
      'from machine import ADC, Pin, PWM',
      'import time',
      '',
      `knob = ADC(Pin(${adcPin}))`,
      `motor = PWM(Pin(${pwmPin}))`,
      'motor.freq(2000)',
      `MIN_START_DUTY = ${minRunDutyU16}  # 50% steady minimum duty after 150 ms 90% kick-start (cold-start threshold is 67%)`,
      `KICK_START_DUTY = ${kickDutyU16}  # 90% breakaway pulse from rest`,
      'KICK_START_MS = 150',
      'current_duty = 0',
      '',
      'while True:',
      '    raw = knob.read_u16()',
      '    if raw < 5000:',
      '        target = 0',
      '    else:',
      '        span = (raw - 5000) / 60535.0',
      '        target = int(MIN_START_DUTY + span * (65535 - MIN_START_DUTY))',
      '    if current_duty == 0 and target > 0:',
      '        # Kick-start pulse overcomes brush and rubber-band static friction from rest',
      '        motor.duty_u16(KICK_START_DUTY)',
      '        time.sleep_ms(KICK_START_MS)',
      '        current_duty = target',
      '    else:',
      '        step = 1800',
      '        if current_duty < target:',
      '            current_duty = min(target, current_duty + step)',
      '        elif current_duty > target:',
      '            current_duty = max(target, current_duty - step)',
      '    motor.duty_u16(current_duty)',
      '    time.sleep_ms(20)',
      '',
    ].join('\n');
  } else if (map.neopixelGpio !== undefined && map.encoders.length > 0 && map.encoders[0].a !== undefined && map.encoders[0].b !== undefined) {
    const enc = map.encoders[0];
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# 5x5 WS2812 NeoPixel matrix DIN=GP${map.neopixelGpio}; EC11E encoder A=GP${enc.a}, B=GP${enc.b}${enc.sw !== undefined ? `, SW=GP${enc.sw}` : ''}`,
      'from machine import Pin',
      'import neopixel, time',
      '',
      `np = neopixel.NeoPixel(Pin(${map.neopixelGpio}), 25)`,
      `enc_a = Pin(${enc.a}, Pin.IN, Pin.PULL_UP)`,
      `enc_b = Pin(${enc.b}, Pin.IN, Pin.PULL_UP)`,
      ...(enc.sw !== undefined ? [`enc_sw = Pin(${enc.sw}, Pin.IN, Pin.PULL_UP)`] : []),
      'SCENES = [(48, 8, 24), (8, 42, 48), (48, 28, 4), (16, 48, 12)]',
      'scene = 0',
      'last_a = enc_a.value()',
      '',
      'def paint():',
      '    r, g, b = SCENES[scene % len(SCENES)]',
      '    for i in range(25):',
      '        np[i] = (r, g, b)',
      '    np.write()',
      '',
      'paint()',
      'while True:',
      '    a = enc_a.value()',
      '    if a != last_a and a == 0:',
      '        scene += 1 if enc_b.value() else -1',
      '        paint()',
      '    last_a = a',
      '    time.sleep_ms(3)',
      '',
    ].join('\n');
  } else if (map.mic && map.leds.length > 0) {
    const ledPins = map.leds.map(l => l.gpio).join(', ');
    const btnLine = map.buttons.length > 0 ? `relight = Pin(${map.buttons[0].gpio}, Pin.IN, Pin.PULL_UP)` : 'relight = None';
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# Flame PWM LEDs: ${map.leds.map(l => `GP${l.gpio}`).join(', ')}; I2S mic BCLK=GP${map.mic.bclk}, WS=GP${map.mic.ws}, DOUT=GP${map.mic.dout}`,
      'from machine import I2S, Pin, PWM',
      'import random, time',
      '',
      `flames = [PWM(Pin(p)) for p in [${ledPins}]]`,
      'for f in flames: f.freq(1000)',
      btnLine,
      `mic = I2S(0, sck=Pin(${map.mic.bclk}), ws=Pin(${map.mic.ws}), sd=Pin(${map.mic.dout}), mode=I2S.RX, bits=16, format=I2S.MONO, rate=8000, ibuf=512)`,
      'buf = bytearray(128)',
      'lit = True',
      '',
      'while True:',
      '    if relight and relight.value() == 0:',
      '        lit = True',
      '    if lit:',
      '        mic.readinto(buf)',
      '        energy = sum(abs(b - 128) for b in buf) // len(buf)',
      '        if energy > 72:',
      '            lit = False',
      '            for f in flames: f.duty_u16(0)',
      '        else:',
      '            for f in flames: f.duty_u16(random.randint(24000, 62000))',
      '    time.sleep_ms(40)',
      '',
    ].join('\n');
  } else if (map.i2cOled && map.i2cOled.sda !== undefined && map.i2cOled.scl !== undefined && map.buttons.length > 0 && map.buzzers.length > 0 && map.leds.length > 0) {
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# OLED I2C SDA=GP${map.i2cOled.sda}, SCL=GP${map.i2cOled.scl}; Button=GP${map.buttons[0].gpio}; Lamp=GP${map.leds[0].gpio}; Buzzer=GP${map.buzzers[0].gpio}`,
      'from machine import I2C, Pin, PWM',
      'import random, time',
      '',
      `i2c = I2C(0, sda=Pin(${map.i2cOled.sda}), scl=Pin(${map.i2cOled.scl}))`,
      `btn = Pin(${map.buttons[0].gpio}, Pin.IN, Pin.PULL_UP)`,
      `lamp = Pin(${map.leds[0].gpio}, Pin.OUT)`,
      `bz = PWM(Pin(${map.buzzers[0].gpio}))`,
      '',
      'while True:',
      '    lamp.value(0)',
      '    time.sleep_ms(random.randint(1500, 4500))',
      '    lamp.value(1)',
      '    bz.freq(880); bz.duty_u16(20000); time.sleep_ms(40); bz.duty_u16(0)',
      '    t0 = time.ticks_ms()',
      '    while btn.value() == 1: time.sleep_ms(1)',
      '    ms = time.ticks_diff(time.ticks_ms(), t0)',
      '    print("Reaction:", ms, "ms", "OLED:", i2c.scan())',
      '    time.sleep_ms(1200)',
      '',
    ].join('\n');
  } else if (map.i2cOled && map.i2cOled.sda !== undefined && map.i2cOled.scl !== undefined) {
    const btnPin = map.buttons[0]?.gpio;
    const ledPins = map.leds.map(l => l.gpio).join(', ');
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# RP2040 internal ADC(4) temp sensor + OLED I2C SDA=GP${map.i2cOled.sda}, SCL=GP${map.i2cOled.scl}${btnPin !== undefined ? `, unit button=GP${btnPin}` : ''}`,
      'from machine import ADC, I2C, Pin',
      'import time',
      '',
      'sensor = ADC(4)',
      `i2c = I2C(0, sda=Pin(${map.i2cOled.sda}), scl=Pin(${map.i2cOled.scl}))`,
      ...(btnPin !== undefined ? [`unit_btn = Pin(${btnPin}, Pin.IN, Pin.PULL_UP)`] : []),
      ...(map.leds.length > 0 ? [`leds = [Pin(p, Pin.OUT) for p in [${ledPins}]]`] : []),
      'use_f = False',
      '',
      'while True:',
      '    v = sensor.read_u16() * (3.3 / 65535)',
      '    temp_c = 27.0 - (v - 0.706) / 0.001721',
      ...(btnPin !== undefined ? ['    if unit_btn.value() == 0: use_f = not use_f'] : []),
      '    val = temp_c * 9 / 5 + 32 if use_f else temp_c',
      '    print(f"{val:.1f} " + ("F" if use_f else "C"), "OLED:", i2c.scan())',
      ...(map.leds.length >= 3 ? ['    idx = 0 if temp_c < 20 else (1 if temp_c < 26 else 2)', '    for i, l in enumerate(leds): l.value(1 if i == idx else 0)'] : []),
      '    time.sleep_ms(500)',
      '',
    ].join('\n');
  } else if (map.buttons.length > 0 && map.buzzers.length > 0 && map.leds.length > 0) {
    const ledPins = map.leds.map(l => l.gpio).join(', ');
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# Button=GP${map.buttons[0].gpio}; Piezo=GP${map.buzzers[0].gpio}; Dancing LEDs=${map.leds.map(l => `GP${l.gpio}`).join(', ')}`,
      'from machine import Pin, PWM',
      'import time',
      '',
      `btn = Pin(${map.buttons[0].gpio}, Pin.IN, Pin.PULL_UP)`,
      `bz = PWM(Pin(${map.buzzers[0].gpio}))`,
      `leds = [Pin(p, Pin.OUT) for p in [${ledPins}]]`,
      'TUNE = [(262, 180), (294, 180), (330, 180), (392, 260), (330, 180), (392, 360)]',
      '',
      'while True:',
      '    if btn.value() == 0:',
      '        for idx, (hz, ms) in enumerate(TUNE):',
      '            for i, l in enumerate(leds): l.value(1 if i == idx % len(leds) else 0)',
      '            bz.freq(hz); bz.duty_u16(24000)',
      '            time.sleep_ms(ms)',
      '            bz.duty_u16(0); time.sleep_ms(40)',
      '        for l in leds: l.value(0)',
      '    time.sleep_ms(20)',
      '',
    ].join('\n');
  } else if (map.encoders.length > 0 && map.encoders[0].a !== undefined && map.encoders[0].b !== undefined && map.leds.length > 0) {
    code = buildKnobDimmerScript(title, map);
  } else if (map.buttons.length > 0 && map.leds.length > 0) {
    code = buildButtonLedsScript(title, map);
  } else if (map.buzzers.length > 0) {
    code = buildBuzzerScript(title, map);
  } else if (
    map.oled &&
    map.oled.sck !== undefined &&
    map.oled.mosi !== undefined &&
    map.oled.cs !== undefined &&
    map.oled.dc !== undefined &&
    map.oled.rst !== undefined
  ) {
    code = buildOledScript(title, map.oled);
  } else if (
    map.tft &&
    map.tft.sck !== undefined &&
    map.tft.mosi !== undefined &&
    map.tft.cs !== undefined &&
    map.tft.dc !== undefined &&
    map.tft.rst !== undefined
  ) {
    code = buildTftScript(title, map.tft);
  } else if (map.pots.length > 0 && map.leds.length > 0) {
    const adcPin = map.pots[0].adcGpio;
    const ledPins = map.leds.map(l => l.gpio).join(', ');
    code = [
      `# ${title} — MicroPython for Raspberry Pi Pico`,
      '# NOT RUN ON A REAL BOARD. Check every pin number before powering up.',
      `# BPM knob ADC=GP${adcPin}; Heartbeat PWM LEDs=${map.leds.map(l => `GP${l.gpio}`).join(', ')}`,
      'from machine import ADC, Pin, PWM',
      'import time',
      '',
      `knob = ADC(Pin(${adcPin}))`,
      `leds = [PWM(Pin(p)) for p in [${ledPins}]]`,
      'for l in leds: l.freq(1000)',
      'CURVE = [2000, 18000, 62000, 26000, 8000, 48000, 16000, 4000, 1500, 1500, 1500, 1500]',
      '',
      'while True:',
      '    bpm = 50 + int((knob.read_u16() / 65535) * 80)',
      '    step_ms = int((60000 / bpm) / len(CURVE))',
      '    for duty in CURVE:',
      '        for l in leds: l.duty_u16(duty)',
      '        time.sleep_ms(step_ms)',
      '',
    ].join('\n');
  } else if (map.leds.length > 0) {
    code = buildLedsOnlyScript(title, map);
  } else {
    return null;
  }

  return {
    filename: `${slug}-main.py`,
    code,
    disclaimer: MICROPYTHON_DISCLAIMER,
  };
}
