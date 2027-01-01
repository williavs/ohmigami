// Verified board profiles, per-kind wiring tables, and pin-label classifier.
// Board limits & hookup rules adapted from Perfwright (Apache-2.0, src/wiring/perfwright/)
// and Tackjoint (GPL-3.0-or-later, commit 2f6fc5e: src/core/hookupGen.ts).
// Licensed under the GNU General Public License v3.0 or later (see LICENSE).
// Every pinout entry cites its maker datasheet or verified KiCad/Adafruit footprint; unknown pins are never guessed.
import {
  ADAFRUIT_BOARD_PROFILES,
  ADAFRUIT_DISPLAY_TABLE,
  ADAFRUIT_SENSOR_TABLE,
  AUDIO_TABLE,
  DRIVER_TABLE as ADAFRUIT_DRIVER_TABLE,
  MODULE_TABLE,
  POWER_MODULE_TABLE,
  type AudioSpec,
  type DriverSpec,
  type ModuleSpec,
  type PowerModuleSpec,
} from './adafruit-tables.ts';
import type { PinJob } from './types.ts';

export { AUDIO_TABLE, MODULE_TABLE, POWER_MODULE_TABLE };

export const DRIVER_TABLE: Readonly<Record<string, DriverSpec>> = {
  'kc-l293d': {
    interface: 'hbridge',
    supplyV: 5,
    motorV: 5,
    drawMa: 60,
    pins: {
      power: 'VCC1',
      motorPower: 'VCC2',
      gnd: 'GND1',
      in1: '1A',
      in2: '2A',
      enableHigh: ['EN12'],
    },
    source: 'Texas Instruments L293D DIP-16 datasheet (5 V logic VCC1, 5 V motor VCC2, EN12 high, 1A/2A inputs)',
  },
  ...ADAFRUIT_DRIVER_TABLE,
};
export type { AudioSpec, DriverSpec, ModuleSpec, PowerModuleSpec };

export type BoardProfile = {
  id: string;
  name: string;
  logicV: 3.3 | 5;
  v33Pin: string;
  v5Pin?: string;
  gndPins: readonly string[];
  i2c: { sda: string; scl: string };
  spi: { sck: string; mosi: string; miso: string; cs: string };
  adcPins: readonly string[];
  /** Ordered GPIO pool: general-purpose pins first, bus/ADC/UART pins last as overflow. */
  gpioPins: readonly string[];
  maxPinMa: number;
  maxTotalGpioMa: number;
  rail33Ma: number;
  rail5Ma: number;
  /** True for bare microcontroller chips (like ATtiny85) that have no onboard USB port and need external power. */
  needsExternalSupply?: boolean;
  source: string;
};

export const BOARD_PROFILES: Readonly<Record<string, BoardProfile>> = {
  'kc-pico-2-w': {
    id: 'kc-pico-2-w',
    name: 'Raspberry Pi Pico 2 W',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: 'VBUS',
    gndPins: ['GND1', 'GND2', 'GND3', 'GND4', 'GND5', 'GND6', 'GND7', 'GND8'],
    i2c: { sda: 'GP4', scl: 'GP5' },
    spi: { sck: 'GP18', mosi: 'GP19', miso: 'GP16', cs: 'GP17' },
    adcPins: ['GP26', 'GP27', 'GP28'],
    gpioPins: [
      'GP2', 'GP3', 'GP6', 'GP7', 'GP8', 'GP9', 'GP10', 'GP11', 'GP12', 'GP13', 'GP14', 'GP15',
      'GP20', 'GP21', 'GP22', 'GP0', 'GP1', 'GP17', 'GP16', 'GP18', 'GP19', 'GP26', 'GP27', 'GP28',
      'GP4', 'GP5',
    ],
    maxPinMa: 12,
    maxTotalGpioMa: 50,
    rail33Ma: 300,
    rail5Ma: 500,
    source: 'Raspberry Pi Pico 2 W datasheet (RP2350, 3.3 V logic, 300 mA 3V3 buck-boost)',
  },
  pico: {
    id: 'pico',
    name: 'Raspberry Pi Pico',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: 'VBUS',
    gndPins: ['GND1', 'GND2', 'GND3', 'GND4', 'GND5', 'GND6', 'GND7', 'GND8'],
    i2c: { sda: 'GP4', scl: 'GP5' },
    spi: { sck: 'GP18', mosi: 'GP19', miso: 'GP16', cs: 'GP17' },
    adcPins: ['GP26', 'GP27', 'GP28'],
    gpioPins: [
      'GP2', 'GP3', 'GP6', 'GP7', 'GP8', 'GP9', 'GP10', 'GP11', 'GP12', 'GP13', 'GP14', 'GP15',
      'GP20', 'GP21', 'GP22', 'GP0', 'GP1', 'GP17', 'GP16', 'GP18', 'GP19', 'GP26', 'GP27', 'GP28',
      'GP4', 'GP5',
    ],
    maxPinMa: 12,
    maxTotalGpioMa: 50,
    rail33Ma: 300,
    rail5Ma: 500,
    source: 'Raspberry Pi Pico datasheet (RP2040, 3.3 V logic, 300 mA 3V3 buck-boost)',
  },
  'af-5405-qtpy-esp32c3': {
    id: 'af-5405-qtpy-esp32c3',
    name: 'Adafruit QT Py ESP32-C3',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: '5V',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'A3' },
    adcPins: ['A0', 'A1', 'A2', 'A3'],
    gpioPins: ['TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'MOSI', 'MISO', 'SCK', 'SDA', 'SCL'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit QT Py ESP32-C3 (5405) pinout & ESP32-C3 datasheet (3.3 V logic, 500 mA LDO)',
  },
  'af-4600-qtpy-samd21': {
    id: 'af-4600-qtpy-samd21',
    name: 'Adafruit QT Py SAMD21',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: '5V',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'A3' },
    adcPins: ['A0', 'A1', 'A2', 'A3'],
    gpioPins: ['TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'MOSI', 'MISO', 'SCK', 'SDA', 'SCL'],
    maxPinMa: 7,
    maxTotalGpioMa: 65,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit QT Py SAMD21 (4600) pinout & ATSAMD21E18 datasheet (3.3 V logic, 500 mA LDO)',
  },
  'af-4062-feather-nrf52': {
    id: 'af-4062-feather-nrf52',
    name: 'Adafruit Feather nRF52840',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    gpioPins: [
      'D5', 'D6', 'D9', 'D10', 'D11', 'D12', 'D13', 'D2', 'TX', 'RX',
      'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
    ],
    maxPinMa: 10,
    maxTotalGpioMa: 80,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit Feather nRF52840 Express (4062) pinout & nRF52840 datasheet (3.3 V logic)',
  },
  'af-4481-itsybitsy-nrf52': {
    id: 'af-4481-itsybitsy-nrf52',
    name: 'Adafruit ItsyBitsy nRF52840',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    gpioPins: [
      'D5', 'D7', 'D9', 'D10', 'D11', 'D12', 'D13', 'D2', 'TX', 'RX',
      'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
    ],
    maxPinMa: 10,
    maxTotalGpioMa: 80,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit ItsyBitsy nRF52840 Express (4481) pinout & nRF52840 datasheet (3.3 V logic)',
  },
  'af-5302-kb2040': {
    id: 'af-5302-kb2040',
    name: 'Adafruit KB2040',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: 'RAW',
    gndPins: ['GND', 'GND2', 'GND3'],
    i2c: { sda: 'D2', scl: 'D3' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3'],
    gpioPins: [
      'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D2', 'D3', 'D0', 'D1',
      'A0', 'A1', 'A2', 'A3', 'SCK', 'MOSI', 'MISO',
    ],
    maxPinMa: 12,
    maxTotalGpioMa: 50,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit KB2040 (5302) pinout & RP2040 datasheet (3.3 V logic, 500 mA LDO)',
  },
  'arduino-nano-r4': {
    id: 'arduino-nano-r4',
    name: 'Arduino Nano R4',
    logicV: 5,
    v33Pin: '3V3',
    v5Pin: '5V',
    gndPins: ['GND', 'GND2'],
    i2c: { sda: 'A4', scl: 'A5' },
    spi: { sck: 'D13', mosi: 'D11', miso: 'D12', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'],
    gpioPins: [
      'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13',
      'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'TX1', 'RX0',
    ],
    maxPinMa: 8,
    maxTotalGpioMa: 80,
    rail33Ma: 300,
    rail5Ma: 500,
    source: 'Arduino Nano R4 (ABX00142) official pinout & Renesas RA4M1 datasheet (5 V logic, 30-pin)',
  },
  'arduino-uno-r4-wifi': {
    id: 'arduino-uno-r4-wifi',
    name: 'Arduino Uno R4 WiFi',
    logicV: 5,
    v33Pin: '3V3',
    v5Pin: '5V',
    gndPins: ['GND', 'GND2', 'GND3'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'D13', mosi: 'D11', miso: 'D12', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    gpioPins: [
      'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13',
      'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'D1', 'D0', 'SDA', 'SCL',
    ],
    maxPinMa: 8,
    maxTotalGpioMa: 80,
    rail33Ma: 300,
    rail5Ma: 500,
    source: 'Arduino Uno R4 WiFi (ABX00087) official pinout & Renesas RA4M1 datasheet (5 V logic)',
  },
  'fc-esp32-devkit-v1': {
    id: 'fc-esp32-devkit-v1',
    name: 'ESP32 DevKit V1 (30-pin)',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: 'VIN',
    gndPins: ['GND', 'GND2'],
    i2c: { sda: 'D21', scl: 'D22' },
    spi: { sck: 'D18', mosi: 'D23', miso: 'D19', cs: 'D5' },
    adcPins: ['D32', 'D33', 'D34', 'D35', 'VP', 'VN'],
    gpioPins: [
      'D4', 'D13', 'D14', 'D25', 'D26', 'D27', 'D32', 'D33', 'D15', 'D2',
      'D5', 'D18', 'D19', 'D21', 'D22', 'D23', 'D12', 'TX2', 'RX2',
    ],
    maxPinMa: 12,
    maxTotalGpioMa: 150,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'DOIT ESP32 DevKit V1 30-pin pinout & Espressif ESP32-WROOM-32 datasheet (3.3 V logic)',
  },
  'af-5426-qtpy-esp32-s3': {
    id: 'af-5426-qtpy-esp32-s3',
    name: 'Adafruit QT Py ESP32-S3',
    logicV: 3.3,
    v33Pin: '3V3',
    v5Pin: '5V',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MO', miso: 'MI', cs: 'A3' },
    adcPins: ['A0', 'A1', 'A2', 'A3'],
    gpioPins: ['TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'MO', 'MI', 'SCK', 'SDA', 'SCL'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit QT Py ESP32-S3 (5426) pinout & Espressif ESP32-S3 datasheet (3.3 V logic, 500 mA LDO)',
  },
  'kc-attiny85': {
    id: 'kc-attiny85',
    name: 'Microchip ATtiny85',
    logicV: 5,
    v33Pin: 'VCC',
    v5Pin: 'VCC',
    gndPins: ['GND'],
    i2c: { sda: 'PB0', scl: 'PB2' },
    spi: { sck: 'PB2', mosi: 'PB0', miso: 'PB1', cs: 'PB3' },
    adcPins: ['PB4', 'PB3', 'PB2'],
    gpioPins: ['PB0', 'PB1', 'PB2', 'PB3', 'PB4'],
    maxPinMa: 20,
    maxTotalGpioMa: 60,
    rail33Ma: 150,
    rail5Ma: 150,
    needsExternalSupply: true,
    source: 'Microchip Technology — ATtiny25/V / ATtiny45/V / ATtiny85/V 8-bit AVR Microcontroller',
  },
  ...ADAFRUIT_BOARD_PROFILES,
};

export type DisplaySpec = {
  interface: 'i2c' | 'spi' | 'neopixel' | 'hd44780' | '7seg-1digit' | '7seg-4digit';
  supplyV: 3.3 | 5;
  drawMa: number;
  i2cAddress?: number;
  pins: {
    power: string;
    power2?: string;
    gnd: string;
    sda?: string;
    scl?: string;
    sck?: string;
    mosi?: string;
    miso?: string;
    cs?: string;
    dc?: string;
    rst?: string;
    lite?: string;
    din?: string;
    vo?: string;
    rs?: string;
    rw?: string;
    e?: string;
    data4?: readonly string[];
    blAnode?: string;
    blCathode?: string;
    segments?: readonly string[];
    digits?: readonly string[];
    commonType?: 'cathode' | 'anode';
  };
  optionalPins: readonly string[];
  source: string;
};

export const DISPLAY_TABLE: Readonly<Record<string, DisplaySpec>> = {
  'af-4440-oled-0-91': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 25,
    i2cAddress: 0x3c,
    pins: { power: 'VIN', gnd: 'GND', sda: 'SDA', scl: 'SCL', rst: 'RST' },
    optionalPins: ['3V3'],
    source: 'Adafruit 4440 0.91in SSD1306 STEMMA QT guide (I2C 0x3C, 3.3 V or 5 V VIN)',
  },
  'af-938-oled-128x64': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 35,
    pins: { power: 'VIN', gnd: 'GND', mosi: 'DATA', sck: 'CLK', dc: 'DC', rst: 'RST', cs: 'CS' },
    optionalPins: ['3V3'],
    source: 'Adafruit 938 1.3in SSD1306 OLED guide (SPI mode default: DATA=MOSI, CLK=SCK)',
  },
  'kc-adafruit-ssd1306': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 35,
    pins: { power: 'VIN', gnd: 'GND', mosi: 'DATA', sck: 'CLK', dc: 'DC', rst: 'RST', cs: 'CS' },
    optionalPins: ['3V3'],
    source: 'KiCad Adafruit_SSD1306 footprint & Adafruit 1.3in OLED guide (SPI mode)',
  },
  'af-4313-tft-1-3': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 50,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'CS', dc: 'DC', rst: 'RST', lite: 'LITE' },
    optionalPins: ['3V3', 'SDCS'],
    source: 'Adafruit 4313 1.3in 240x240 ST7789 IPS TFT guide (SPI, 3.3 V logic)',
  },
  st7789: {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 50,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'TFT_CS', dc: 'DC', rst: 'RST', lite: 'LITE' },
    optionalPins: ['3V3', 'SD_CS'],
    source: 'Adafruit 4313 ST7789 TFT guide (SPI, 3.3 V logic)',
  },
  'af-2090-tft-2-8': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 90,
    pins: { power: 'VIN', gnd: 'GND', sck: 'CLK', mosi: 'MOSI', miso: 'MISO', cs: 'CS', dc: 'DC', rst: 'RST', lite: 'LITE' },
    optionalPins: ['3V3', 'GND2', 'IRQ', 'SDA', 'SCL', 'IM3', 'IM2', 'IM1', 'IM0', 'CCS', 'CD'],
    source: 'Adafruit 2090 2.8in ILI9341 capacitive touch TFT guide (SPI header)',
  },
  'af-5646-neopixel-5x5': {
    interface: 'neopixel',
    supplyV: 5,
    drawMa: 150,
    pins: { power: '5V', gnd: 'GND', din: 'DIN' },
    optionalPins: ['A0', 'A1', 'A2', 'SDA', 'SCL', 'TX', 'RX', 'SCK', 'MISO', 'MOSI', '3V3'],
    source: 'Adafruit 5646 5x5 NeoPixel Grid BFF guide (5 V WS2812, DIN via closed SJ4 + 330 ohm resistor)',
  },
  'kc-wc1602a-lcd1602': {
    interface: 'hd44780',
    supplyV: 5,
    drawMa: 25,
    pins: {
      power: 'VDD',
      gnd: 'VSS',
      vo: 'VO',
      rs: 'RS',
      rw: 'RW',
      e: 'E',
      data4: ['D4', 'D5', 'D6', 'D7'],
      blAnode: 'A',
      blCathode: 'K',
    },
    optionalPins: ['D0', 'D1', 'D2', 'D3'],
    source: 'Winstar WH1602A / Hitachi HD44780 16x2 character LCD datasheet (4-bit mode: RS, E, D4..D7; RW->GND)',
  },
  'kc-7segmentled-lts6760-l': {
    interface: '7seg-1digit',
    supplyV: 3.3,
    drawMa: 15,
    pins: {
      power: '3',
      gnd: '3',
      segments: ['7', '6', '4', '2', '1', '9', '10'],
      commonType: 'cathode',
    },
    optionalPins: ['5', '8'],
    source: 'Lite-On LTS-6760 / LTS-6780 single-digit 7-segment datasheet (3/8=common, 7=A, 6=B, 4=C, 2=D, 1=E, 9=F, 10=G, 5=DP)',
  },
  'kc-ca56-12ewa-4digit': {
    interface: '7seg-4digit',
    supplyV: 3.3,
    drawMa: 30,
    pins: {
      power: 'DIG1',
      gnd: 'A',
      segments: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'DP'],
      digits: ['DIG1', 'DIG2', 'DIG3', 'DIG4'],
      commonType: 'anode',
    },
    optionalPins: [],
    source: 'Kingbright CA56-12EWA 4-digit common-anode 7-segment datasheet (12 pins: DIG1..4, A..G, DP)',
  },
  ...ADAFRUIT_DISPLAY_TABLE,
};

export type SensorSpec = {
  interface: 'i2s' | 'i2c' | 'onewire' | 'digital' | 'joystick' | 'ultrasonic' | 'analog-divider';
  supplyV: 3.3 | 5;
  drawMa: number;
  i2cAddress?: number;
  pins: {
    power: string;
    gnd: string;
    sda?: string;
    scl?: string;
    bclk?: string;
    ws?: string;
    dout?: string;
    sel?: string;
    data?: string;
    x?: string;
    y?: string;
    sw?: string;
    trig?: string;
    echo?: string;
  };
  source: string;
};

export const SENSOR_TABLE: Readonly<Record<string, SensorSpec>> = {
  'af-6049-i2s-mic': {
    interface: 'i2s',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VDD', gnd: 'GND', bclk: 'BCLK', ws: 'WS', dout: 'DOUT', sel: 'SEL' },
    source: 'Adafruit 6049 ICS43434 I2S MEMS Microphone guide (3.3 V, SEL->GND for left channel)',
  },
  inmp441: {
    interface: 'i2s',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VDD', gnd: 'GND', bclk: 'SCK', ws: 'WS', dout: 'SD', sel: 'L/R' },
    source: 'InvenSense INMP441 datasheet (3.3 V, L/R->GND for left channel)',
  },
  'tf-hc-sr04': {
    interface: 'ultrasonic',
    supplyV: 5,
    drawMa: 15,
    pins: { power: 'VCC', gnd: 'GND', trig: 'TRIG', echo: 'ECHO' },
    source: 'HC-SR04 ultrasonic distance sensor datasheet (5 V, TRIG/ECHO, 1 kOhm echo protection on 3.3 V boards)',
  },
  'kc-tsop38238': {
    interface: 'digital',
    supplyV: 3.3,
    drawMa: 1,
    pins: { power: 'VS', gnd: 'GND', data: 'OUT' },
    source: 'Vishay TSOP38238 38 kHz IR receiver datasheet (2.5-5.5 V, 1=OUT, 2=GND, 3=VS)',
  },
  'af-5939-ir-receiver': {
    interface: 'digital',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VIN', gnd: 'GND', data: 'SIGNAL' },
    source: 'Adafruit 5939 IR Remote Receiver guide (3-5 V, VIN, GND, SIGNAL)',
  },
  'kc-ldr-5mm': {
    interface: 'analog-divider',
    supplyV: 3.3,
    drawMa: 1,
    pins: { power: '1', gnd: '2' },
    source: 'GL5528 5 mm CdS photoresistor datasheet (voltage divider with 10 kOhm pull-down to ADC)',
  },
  'kc-ntc-thermistor': {
    interface: 'analog-divider',
    supplyV: 3.3,
    drawMa: 1,
    pins: { power: '1', gnd: '2' },
    source: 'Vishay NTCLE100E3 10 kOhm NTC thermistor datasheet (voltage divider with 10 kOhm reference resistor to ADC)',
  },
  ...ADAFRUIT_SENSOR_TABLE,
};

export type RelaySpec = {
  coilA: string;
  coilB: string;
  com: string;
  no: string;
  nc?: string;
  shield?: string;
  coilV: 5;
  coilMa: number;
  source: string;
};

/** Datasheet-verified numbered-pin single-coil relays (IEC A1/A2 relays are matched automatically by pin names). */
export const NUMBERED_RELAY_TABLE: Readonly<Record<string, RelaySpec>> = {
  'kc-spdt-omron-g5v-1': {
    coilA: '1', coilB: '10', com: '5', no: '9', nc: '2', coilV: 5, coilMa: 30,
    source: 'Omron G5V-1 datasheet (pins 1/10 coil, 5/6 COM, 9 NO, 2 NC)',
  },
  'kc-dpdt-omron-g5v-2': {
    coilA: '1', coilB: '16', com: '4', no: '8', nc: '6', coilV: 5, coilMa: 100,
    source: 'Omron G5V-2 datasheet (pins 1/16 coil, pole 1: 4 COM, 8 NO, 6 NC)',
  },
  'kc-spdt-omron-g6e': {
    coilA: '1', coilB: '12', com: '7', no: '6', nc: '10', coilV: 5, coilMa: 40,
    source: 'Omron G6E datasheet (pins 1/12 coil, 7 COM, 6 NO, 10 NC)',
  },
  'kc-dpdt-omron-g6s-2': {
    coilA: '1', coilB: '12', com: '4', no: '5', nc: '3', coilV: 5, coilMa: 28,
    source: 'Omron G6S-2 datasheet (pins 1/12 coil, pole 1: 4 COM, 5 NO, 3 NC)',
  },
  'kc-dpdt-kemet-ec2-nj': {
    coilA: '1', coilB: '12', com: '4', no: '5', nc: '3', coilV: 5, coilMa: 28,
    source: 'KEMET EC2 single-coil datasheet (pins 1/12 coil, pole 1: 4 COM, 5 NO, 3 NC)',
  },
  'kc-dpdt-kemet-ec2-nu': {
    coilA: '1', coilB: '12', com: '4', no: '5', nc: '3', coilV: 5, coilMa: 28,
    source: 'KEMET EC2 single-coil datasheet (pins 1/12 coil, pole 1: 4 COM, 5 NO, 3 NC)',
  },
};

export type BatteryHolderSpec = {
  chemistry: 'alkaline' | 'coin' | 'liion';
  voltageV: number;
  maxMa: number;
  needsProtectedBoard: boolean;
  source: string;
};

export const BATTERY_TABLE: Readonly<Record<string, BatteryHolderSpec>> = {
  'kc-keystone-2462-2xaa': {
    chemistry: 'alkaline', voltageV: 3.0, maxMa: 500, needsProtectedBoard: false,
    source: 'Keystone 2462 2xAA holder (3.0 V alkaline, fused)',
  },
  'kc-keystone-2468-2xaaa': {
    chemistry: 'alkaline', voltageV: 3.0, maxMa: 350, needsProtectedBoard: false,
    source: 'Keystone 2468 2xAAA holder (3.0 V alkaline, fused)',
  },
  'kc-keystone-2479-3xaaa': {
    chemistry: 'alkaline', voltageV: 4.5, maxMa: 350, needsProtectedBoard: false,
    source: 'Keystone 2479 3xAAA holder (4.5 V alkaline, fused)',
  },
  'kc-mpd-bc2aapc-2xaa': {
    chemistry: 'alkaline', voltageV: 3.0, maxMa: 500, needsProtectedBoard: false,
    source: 'MPD BC2AAPC 2xAA holder (3.0 V alkaline, fused)',
  },
  'kc-eagle-12bh611-gr': {
    chemistry: 'alkaline', voltageV: 9.0, maxMa: 250, needsProtectedBoard: false,
    source: 'Eagle 12BH611-GR 9 V (PP3) battery holder (9 V alkaline stepped down via fused 5 V buck regulator)',
  },
  'kc-keystone-103-1x20mm': {
    chemistry: 'coin', voltageV: 3.0, maxMa: 20, needsProtectedBoard: false,
    source: 'Keystone 103 CR2032 20 mm coin cell holder (3.0 V, <= 20 mA)',
  },
  'kc-keystone-104-1x23mm': {
    chemistry: 'coin', voltageV: 3.0, maxMa: 20, needsProtectedBoard: false,
    source: 'Keystone 104 23 mm coin cell holder (3.0 V, <= 20 mA)',
  },
  'kc-keystone-105-1x2430': {
    chemistry: 'coin', voltageV: 3.0, maxMa: 20, needsProtectedBoard: false,
    source: 'Keystone 105 CR2430 coin cell holder (3.0 V, <= 20 mA)',
  },
  'kc-keystone-106-1x20mm': {
    chemistry: 'coin', voltageV: 3.0, maxMa: 20, needsProtectedBoard: false,
    source: 'Keystone 106 CR2032 20 mm coin cell holder (3.0 V, <= 20 mA)',
  },
  'kc-keystone-107-1x23mm': {
    chemistry: 'coin', voltageV: 3.0, maxMa: 20, needsProtectedBoard: false,
    source: 'Keystone 107 23 mm coin cell holder (3.0 V, <= 20 mA)',
  },
  'kc-keystone-500': {
    chemistry: 'coin', voltageV: 3.0, maxMa: 20, needsProtectedBoard: false,
    source: 'Keystone 500 coin cell holder (3.0 V, <= 20 mA)',
  },
  'kc-batteryholder-18650': {
    chemistry: 'liion', voltageV: 3.7, maxMa: 1000, needsProtectedBoard: true,
    source: 'MPD BK-18650-PC2 holder (requires protected charger/boost board + fuse; never wired bare)',
  },
  'cell18650-tabs': {
    chemistry: 'liion', voltageV: 3.7, maxMa: 1000, needsProtectedBoard: true,
    source: 'own 18650 cell with factory spot-welded nickel tabs (green, 18.3x65 mm, 43.8-46 g; fuse right at + tab required)',
  },
  'cell18650-tabs-blue': {
    chemistry: 'liion', voltageV: 3.7, maxMa: 1000, needsProtectedBoard: true,
    source: 'own 18650 cell with factory spot-welded nickel tabs (blue, 18.3x65 mm, 43.8-46 g; fuse right at + tab required)',
  },
  'cell18650-tabs-red': {
    chemistry: 'liion', voltageV: 3.7, maxMa: 1000, needsProtectedBoard: true,
    source: 'own 18650 cell with factory spot-welded nickel tabs (red, 18.3x65 mm, 43.8-46 g; fuse right at + tab required)',
  },
  'cell18650-protected-tabs': {
    chemistry: 'liion', voltageV: 3.7, maxMa: 1000, needsProtectedBoard: true,
    source: 'own protected 18650 cell with factory solder tabs (~69 mm, ~47-50 g typical; side ridge on +Y)',
  },
  'holder-18650-open': {
    chemistry: 'liion', voltageV: 3.7, maxMa: 1000, needsProtectedBoard: true,
    source: 'own generic open 18650 battery holder (74 mm, ~10-14 g typical; check your own holder)',
  },
};

/** 3-pin drop-in 78xx-pinout DC-DC buck converters: pin 1 = Vin, pin 2 = GND, pin 3 = Vout (datasheets verified). */
export const DCDC_78XX_IDS = new Set([
  'kc-dcdc-murata-oki-78sr',
  'kc-dcdc-murata-oki-7-2',
  'kc-dcdc-recom-r-78b-2-0',
  'kc-dcdc-recom-r-78e-0-5',
  'kc-dcdc-recom-r-78hb-0-5',
  'kc-dcdc-recom-r-78hb-2',
  'kc-dcdc-traco-tsr-1-tht',
]);

/** Mains AC-DC converters are NEVER allowed in bare-wire circuit sculptures. */
export const isMainsPart = (id: string, name = ''): boolean =>
  /^kc-acdc-/i.test(id) || /\bAC-DC\b/i.test(name);

/** Buzzers whose datasheet requires > 5 V (cannot run directly from 3.3 V / 5 V USB logic). */
export const HIGH_VOLTAGE_BUZZERS: Readonly<Record<string, number>> = {
  'kc-indicator-pui-ai-1440': 24,
};

/** Default proven public/lib helper part IDs (never procedural boxes). */
export const HELPERS = {
  resistor: 'kc-r-axial-din0207-l6-3m',
  capacitor: 'kc-c-disc-d5-0mm-w2-5mm',
  ecap: 'kc-cp-radial-d5-0mm-p2-5',
  diode: 'kc-d-do-41-sod81-p10-16m',
  led: 'kc-led-d5-0mm',
  npn: 'kc-2n3904',
  mosfet: 'kc-irlz44n',
  fuse: 'kc-fuseholder-tr5-littel',
  ptcFuse: 'kc-ptc-0zre0025ff',
  ptcFuse550: 'kc-ptc-0zre0055ff',
  usbSupply: 'af-4090-usbc-breakout',
  powerTerminal: 'kc-phoenix-mkds-1-5-2-5',
  protectedCharger: 'af-2465-powerboost-1000c',
  powerSwitch: 'sf-sw-slide-spdt',
  dcdc5v: 'kc-dcdc-murata-oki-78sr',
  uln2003: 'kc-uln2003',
  header3: 'kc-1x03-p2-54mm-vertical',
  header5: 'kc-1x05-p2-54mm-vertical',
  defaultBoard: 'kc-pico-2-w',
} as const;

/**
 * Pin-label classifier adapted from Tackjoint's src/core/hookupGen.ts and extended for
 * display (`DATA`, `CLK`, `TFTCS`, `TFTDC`, `SDCS`, `LITE`), I2S (`BCLK`, `WS`, `DOUT`, `SEL`),
 * NeoPixel (`DIN`), and IEC relay (`A1`, `A2`) labels. Returns `'unknown'` if a label says nothing.
 */
export function classifyPinLabel(label: string, kind = '', role?: string): PinJob {
  const norm = label.trim().toUpperCase().replace(/\s+\d+$/, '');
  if (/^(NC|N\/C|DNC|~|UNUSED)$/.test(norm)) return 'nc';
  if (/^(GND\d*|G\d+|AGND|DGND|PGND|GNDA|GNDD|VSS|0V|-|S)$/.test(norm)) return 'gnd';
  if (/^(\+?3V3|\+?3\.3V|3VO)$/.test(norm)) return 'v33';
  if (/^(\+?5V|\+?5\.0V|VBUS|USB)$/.test(norm)) return 'v5';
  if (/^(VBAT|BAT|VLIPO)$/.test(norm)) return 'vbat';
  if (/^(VIN|VCC\d*|VDD\d*|RAW|VSYS|V\+|VS)$/.test(norm)) return 'vin';
  if (/^(SDA\d*|I2C_?SDA)$/.test(norm)) return 'sda';
  if (/^(SCL\d*|I2C_?SCL)$/.test(norm)) return 'scl';
  if (/^(SCK|SCLK|CLK|SPI_?SCK)$/.test(norm)) return kind === 'sensor' ? 'i2s-bclk' : 'sck';
  if (/^(BCLK)$/.test(norm)) return 'i2s-bclk';
  if (/^(WS|LRCLK)$/.test(norm)) return 'i2s-ws';
  if (/^(DOUT|SD)$/.test(norm) && kind === 'sensor') return 'i2s-dout';
  if (/^(SEL|L\/R|SELECT)$/.test(norm) && kind === 'sensor') return 'i2s-sel';
  if (/^(MOSI|COPI|SDI|DATA|MOSI_SDA)$/.test(norm)) return 'mosi';
  if (/^(MISO|CIPO|SDO)$/.test(norm)) return 'miso';
  if (/^(CS|NCS|!CS|SS|TFT_?CS)$/.test(norm)) return 'cs';
  if (/^(SD_?CS|CARDCS|CCS|CD|IRQ|IM\d)$/.test(norm)) return 'optional';
  if (/^(DIN)$/.test(norm)) return 'din';
  if (/^(DC|D\/C|TFTDC)$/.test(norm)) return 'gpio-out';
  if (/^(RST|RESET|!RESET|RES|!RST)$/.test(norm)) return 'reset';
  if (/^(EN|ENABLE|!EN)$/.test(norm)) return 'enable';
  if (/^(LITE|BL|BLK|BACKLIGHT)$/.test(norm)) return 'backlight';
  if (/^(AO|AOUT\d*|VOUT|ANALOG|VR[XY])$/.test(norm)) return 'adc';
  if (/^(A|ANODE)$/.test(norm) && (kind === 'led' || kind === 'diode')) return 'anode';
  if (/^(K|CATHODE)$/.test(norm) && (kind === 'led' || kind === 'diode')) return 'cathode';
  if (kind === 'relay' && norm === 'A1') return 'coil-a';
  if (kind === 'relay' && norm === 'A2') return 'coil-b';
  if (role === 'ground') return 'gnd';
  if (role === 'power') return 'vin';
  if (role === 'in') return 'gpio-out';
  if (role === 'out') return 'gpio-in';
  if (role === 'io') return 'gpio-io';
  return 'unknown';
}
