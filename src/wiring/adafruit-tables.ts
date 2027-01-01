// Verified wiring tables for real Adafruit, SparkFun and KiCad parts in public/lib/.
// Every pin name matches public/lib/index.json verbatim; pins not listed stay open and are named.
import type { BoardProfile, DisplaySpec, SensorSpec } from './tables.ts';

export type AudioSpec = {
  interface: 'i2s' | 'analog-amp' | 'trigger';
  supplyV: 3.3 | 5;
  drawMa: number;
  i2cAddress?: number;
  pins: {
    power: string;
    gnd: string;
    bclk?: string;
    ws?: string;
    din?: string;
    inPos?: string;
    inNeg?: string;
    enable?: string;
    sda?: string;
    scl?: string;
    trig?: string;
  };
  source: string;
};

export type DriverSpec = {
  interface: 'hbridge' | 'stepper' | 'mosfet' | 'i2c';
  supplyV: 3.3 | 5;
  motorV?: 5;
  drawMa: number;
  i2cAddress?: number;
  pins: {
    power: string;
    motorPower?: string;
    gnd: string;
    in1?: string;
    in2?: string;
    step?: string;
    dir?: string;
    enableHigh?: readonly string[];
    enableLow?: readonly string[];
    sig?: string;
    sda?: string;
    scl?: string;
  };
  source: string;
};

export type ModuleSpec = {
  interface: 'i2c' | 'spi' | 'nav-encoder' | 'neokey' | 'neopixel';
  supplyV: 3.3 | 5;
  drawMa: number;
  i2cAddress?: number;
  pins: {
    power: string;
    gnd: string;
    gnd2?: string;
    sda?: string;
    scl?: string;
    sck?: string;
    mosi?: string;
    miso?: string;
    cs?: string;
    rst?: string;
    din?: string;
    sw?: string;
    swGnd?: string;
    inputs?: readonly string[];
  };
  source: string;
};

export type PowerModuleSpec = {
  role: 'usbc' | 'boost' | 'charger' | 'buck-5v' | 'boost-5v' | 'coin' | 'powerswitch';
  supplyV: 3.3 | 5;
  pins: {
    vin?: string;
    vout?: string;
    vbat?: string;
    gnd: string;
    en?: string;
  };
  source: string;
};

function featherProfile(
  id: string,
  name: string,
  v33Pin: string,
  v5Pin: string,
  gndPins: string[],
  adcPins: string[],
  gpioPins: string[],
  maxPinMa: number,
  maxTotalGpioMa: number,
  source: string,
): BoardProfile {
  return {
    id,
    name,
    logicV: 3.3,
    v33Pin,
    v5Pin,
    gndPins,
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'D10' },
    adcPins,
    gpioPins,
    maxPinMa,
    maxTotalGpioMa,
    rail33Ma: 500,
    rail5Ma: 500,
    source,
  };
}

const FEATHER_STD_ADC = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
const FEATHER_STD_GPIO = [
  'D5', 'D6', 'D9', 'D10', 'D11', 'D12', 'D13', 'TX', 'RX',
  'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
];
const FEATHER_M0_GPIO = [
  'D5', 'D6', 'D9', 'D10', 'D11', 'D12', 'D13', 'D0', 'D1',
  'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
];
const FEATHER_RP2040_ADC = ['A0', 'A1', 'A2', 'A3'];
const FEATHER_RP2040_GPIO = [
  'D4', 'D5', 'D6', 'D9', 'D10', 'D11', 'D12', 'D13', 'D24', 'D25', 'TX', 'RX',
  'A0', 'A1', 'A2', 'A3', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
];

function qtpyProfile(
  id: string,
  name: string,
  v33Pin: string,
  maxPinMa: number,
  maxTotalGpioMa: number,
  source: string,
): BoardProfile {
  return {
    id,
    name,
    logicV: 3.3,
    v33Pin,
    v5Pin: '+5V',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'A3' },
    adcPins: ['A0', 'A1', 'A2', 'A3'],
    gpioPins: ['TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'MOSI', 'MISO', 'SCK', 'SDA', 'SCL'],
    maxPinMa,
    maxTotalGpioMa,
    rail33Ma: 500,
    rail5Ma: 500,
    source,
  };
}

export const ADAFRUIT_BOARD_PROFILES: Readonly<Record<string, BoardProfile>> = {
  // --- Feathers ---
  'af-5400-esp32-feather-v2': {
    id: 'af-5400-esp32-feather-v2',
    name: 'Adafruit ESP32 Feather V2',
    logicV: 3.3,
    v33Pin: '3.3V',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'IO33_A9' },
    adcPins: ['A0_DAC2', 'A1_DAC1', 'A2_I34', 'A3_I39', 'A4_I36', 'A5_IO4'],
    gpioPins: [
      'IO13_A12', 'IO12_A11', 'IO27_A10', 'IO33_A9', 'IO15_A8', 'IO32_A7', 'IO14_A6',
      'A5_IO4', 'A0_DAC2', 'A1_DAC1', 'TX/IO7', 'RX/IO8', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
    ],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit ESP32 Feather V2 (5400) pinout (3.3 V logic, A2-A4 input-only)',
  },
  'af-3405-huzzah32-esp32-feather': {
    id: 'af-3405-huzzah32-esp32-feather',
    name: 'Adafruit HUZZAH32 ESP32 Feather',
    logicV: 3.3,
    v33Pin: '3.3V',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'SDA', scl: 'SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'IO33_A9' },
    adcPins: ['A0_DAC2', 'A1_DAC1', 'A2_I34', 'A3_I39', 'A4_IO36', 'A5_IO4'],
    gpioPins: [
      'IO13_A12', 'IO12_A11', 'IO27_A10', 'IO33_A9', 'IO15_A8', 'IO32_A7', 'IO14_A6',
      'IO16', 'IO17', 'IO21', 'A5_IO4', 'A0_DAC2', 'A1_DAC1', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL',
    ],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit HUZZAH32 ESP32 Feather (3405) pinout (3.3 V logic)',
  },
  'af-5323-esp32-s3-feather': featherProfile(
    'af-5323-esp32-s3-feather', 'Adafruit ESP32-S3 Feather', '3.3V', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_STD_GPIO, 20, 150, 'Adafruit ESP32-S3 Feather (5323) pinout (3.3 V logic)',
  ),
  'af-5303-feather-esp32-s2': featherProfile(
    'af-5303-feather-esp32-s2', 'Adafruit Feather ESP32-S2', '3.3V', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_STD_GPIO, 20, 150, 'Adafruit Feather ESP32-S2 (5303) pinout (3.3 V logic)',
  ),
  'af-5300-esp32-s2-tft-feather': featherProfile(
    'af-5300-esp32-s2-tft-feather', 'Adafruit ESP32-S2 TFT Feather', '3.3V', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_STD_GPIO, 20, 150, 'Adafruit ESP32-S2 TFT Feather (5300) pinout (3.3 V logic)',
  ),
  'af-5483-esp32-s3-tft-feather': featherProfile(
    'af-5483-esp32-s3-tft-feather', 'Adafruit ESP32-S3 TFT Feather', '3.3V', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_STD_GPIO, 20, 150, 'Adafruit ESP32-S3 TFT Feather (5483) pinout (3.3 V logic)',
  ),
  'af-5691-esp32-s3-reverse-tft-fea': featherProfile(
    'af-5691-esp32-s3-reverse-tft-fea', 'Adafruit ESP32-S3 Reverse TFT Feather', '3.3V', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_STD_GPIO, 20, 150, 'Adafruit ESP32-S3 Reverse TFT Feather (5691) pinout (3.3 V logic)',
  ),
  'af-2821-feather-huzzah-esp8266': {
    id: 'af-2821-feather-huzzah-esp8266',
    name: 'Adafruit Feather HUZZAH ESP8266',
    logicV: 3.3,
    v33Pin: '3.3V',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'GPIO4/SDA', scl: 'GPIO5/SCL' },
    spi: { sck: 'GPIO14/SCK', mosi: 'GPIO13/MOSI', miso: 'GPIO12/MISO', cs: 'GPIO15' },
    adcPins: ['ADC'],
    gpioPins: ['GPIO0', 'GPIO2', 'GPIO15', 'GPIO16', 'GPIO14/SCK', 'GPIO12/MISO', 'GPIO13/MOSI', 'GPIO4/SDA', 'GPIO5/SCL'],
    maxPinMa: 12,
    maxTotalGpioMa: 80,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit Feather HUZZAH ESP8266 (2821) pinout (3.3 V logic)',
  },
  'af-2995-feather-m0-bluefruit-le': featherProfile(
    'af-2995-feather-m0-bluefruit-le', 'Adafruit Feather M0 Bluefruit LE', '+3V3', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_M0_GPIO, 7, 65, 'Adafruit Feather M0 Bluefruit LE (2995) pinout (SAMD21 3.3 V)',
  ),
  'af-3010-feather-m0-winc1500': featherProfile(
    'af-3010-feather-m0-winc1500', 'Adafruit Feather M0 WINC1500', '+3V3', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_M0_GPIO, 7, 65, 'Adafruit Feather M0 WiFi WINC1500 (3010) pinout (SAMD21 3.3 V)',
  ),
  'af-3178-feather-m0-rfm9x-lora': featherProfile(
    'af-3178-feather-m0-rfm9x-lora', 'Adafruit Feather M0 RFM9x LoRa', '+3V3', 'VBUS', ['GND'],
    FEATHER_STD_ADC, FEATHER_M0_GPIO, 7, 65, 'Adafruit Feather M0 RFM9x LoRa (3178) pinout (SAMD21 3.3 V)',
  ),
  'af-3403-feather-m0-express': featherProfile(
    'af-3403-feather-m0-express', 'Adafruit Feather M0 Express', '+3V3', 'VBUS', ['GND', 'GND 2'],
    FEATHER_STD_ADC, FEATHER_STD_GPIO, 7, 65, 'Adafruit Feather M0 Express (3403) pinout (SAMD21 3.3 V)',
  ),
  'af-3857-feather-m4-express': featherProfile(
    'af-3857-feather-m4-express', 'Adafruit Feather M4 Express', '+3V3', 'VBUS', ['GND'],
    FEATHER_STD_ADC,
    ['D4', 'D5', 'D6', 'D9', 'D10', 'D11', 'D12', 'D13', 'TX_D1', 'RX_D0', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL'],
    7, 65, 'Adafruit Feather M4 Express (3857) pinout (SAMD51 3.3 V)',
  ),
  'af-4516-feather-nrf52840-sense': featherProfile(
    'af-4516-feather-nrf52840-sense', 'Adafruit Feather nRF52840 Sense', '3.3V', 'VBUS', ['GND'],
    FEATHER_STD_ADC, ['D2', ...FEATHER_STD_GPIO], 10, 80, 'Adafruit Feather nRF52840 Sense (4516) pinout (3.3 V)',
  ),
  'af-4884-feather-rp2040': featherProfile(
    'af-4884-feather-rp2040', 'Adafruit Feather RP2040', '+3V3', 'VUSB', ['GND'],
    FEATHER_RP2040_ADC, FEATHER_RP2040_GPIO, 12, 50, 'Adafruit Feather RP2040 (4884) pinout (3.3 V)',
  ),
  'af-5980-feather-rp2040-adalogger': featherProfile(
    'af-5980-feather-rp2040-adalogger', 'Adafruit Feather RP2040 Adalogger', '+3V3', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC, FEATHER_RP2040_GPIO, 12, 50, 'Adafruit Feather RP2040 Adalogger (5980) pinout (3.3 V)',
  ),
  'af-5650-feather-rp2040-scorpio': featherProfile(
    'af-5650-feather-rp2040-scorpio', 'Adafruit Feather RP2040 SCORPIO', '+3V3', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC, FEATHER_RP2040_GPIO, 12, 50, 'Adafruit Feather RP2040 SCORPIO (5650) pinout (3.3 V)',
  ),
  'af-5723-feather-rp2040-usb-host': featherProfile(
    'af-5723-feather-rp2040-usb-host', 'Adafruit Feather RP2040 USB Host', '+3V3', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC, FEATHER_RP2040_GPIO, 12, 50, 'Adafruit Feather RP2040 USB Host (5723) pinout (3.3 V)',
  ),
  'af-5724-rp2040-can-bus-feather': featherProfile(
    'af-5724-rp2040-can-bus-feather', 'Adafruit RP2040 CAN Bus Feather', '+3V3', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC, FEATHER_RP2040_GPIO, 12, 50, 'Adafruit RP2040 CAN Bus Feather (5724) pinout (3.3 V)',
  ),
  'af-5768-rp2040-prop-maker-feathe': featherProfile(
    'af-5768-rp2040-prop-maker-feathe', 'Adafruit RP2040 Prop-Maker Feather', '+3V3', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC, FEATHER_RP2040_GPIO, 12, 50, 'Adafruit RP2040 Prop-Maker Feather (5768) pinout (3.3 V)',
  ),
  'af-6000-feather-rp2350': featherProfile(
    'af-6000-feather-rp2350', 'Adafruit Feather RP2350', '3.3V', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC,
    ['D4', 'D5', 'D6', 'D7', 'D9', 'D10', 'D11', 'D24', 'D25', 'TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL'],
    12, 50, 'Adafruit Feather RP2350 (6000) pinout (RP2350 3.3 V)',
  ),

  // --- QT Pys ---
  'af-4900-qt-py-rp2040': qtpyProfile(
    'af-4900-qt-py-rp2040', 'Adafruit QT Py RP2040', '+3V3', 12, 50, 'Adafruit QT Py RP2040 (4900) pinout (3.3 V)',
  ),
  'af-5325-qt-py-esp32-s2': qtpyProfile(
    'af-5325-qt-py-esp32-s2', 'Adafruit QT Py ESP32-S2', '3.3V', 20, 150, 'Adafruit QT Py ESP32-S2 (5325) pinout (3.3 V)',
  ),
  'af-5395-qt-py-esp32-pico': qtpyProfile(
    'af-5395-qt-py-esp32-pico', 'Adafruit QT Py ESP32 Pico', '3.3V', 20, 150, 'Adafruit QT Py ESP32 Pico (5395) pinout (3.3 V)',
  ),

  // --- ItsyBitsys ---
  'af-3727-itsy-bitsy-m0-express': featherProfile(
    'af-3727-itsy-bitsy-m0-express', 'Adafruit ItsyBitsy M0 Express', '+3V3', 'VBUS', ['GND'],
    FEATHER_STD_ADC,
    ['D2', 'D3', 'D4', 'D7', 'D9', 'D10', 'D11', 'D12', 'D13', 'D0', 'D1', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL'],
    7, 65, 'Adafruit ItsyBitsy M0 Express (3727) pinout (SAMD21 3.3 V)',
  ),
  'af-3800-itsybitsy-m4': featherProfile(
    'af-3800-itsybitsy-m4', 'Adafruit ItsyBitsy M4 Express', '+3V3', 'VBUS', ['GND'],
    FEATHER_STD_ADC,
    ['D2', 'D3', 'D4', 'D7', 'D9', 'D10', 'D11', 'D12', 'D13', 'TX_D1', 'RX_D0', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL'],
    7, 65, 'Adafruit ItsyBitsy M4 Express (3800) pinout (SAMD51 3.3 V)',
  ),
  'af-4888-itsybitsy-rp2040': featherProfile(
    'af-4888-itsybitsy-rp2040', 'Adafruit ItsyBitsy RP2040', '+3V3', 'VBUS', ['GND'],
    FEATHER_RP2040_ADC,
    ['D2', 'D3', 'D4', 'D7', 'D9', 'D10', 'D11', 'D12', 'D13', 'D24', 'D25', 'TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL'],
    12, 50, 'Adafruit ItsyBitsy RP2040 (4888) pinout (3.3 V)',
  ),
  'af-5889-itsybitsy-esp32': {
    ...featherProfile(
      'af-5889-itsybitsy-esp32', 'Adafruit ItsyBitsy ESP32', '3.3V', 'VBUS', ['GND', 'GND 2'],
      FEATHER_STD_ADC,
      ['D7', 'D12', 'D13', 'D14', 'D32', 'D33', 'TX', 'RX', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'SDA', 'SCL'],
      20, 150, 'Adafruit ItsyBitsy ESP32 (5889) pinout (3.3 V)',
    ),
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'D33' },
  },

  // --- Other compact real boards ---
  'af-3500-trinket-m0': {
    id: 'af-3500-trinket-m0',
    name: 'Adafruit Trinket M0',
    logicV: 3.3,
    v33Pin: '3.3V',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'D0_A4_PA08_SDA', scl: 'D2_A1_PA09_SCL_MISO' },
    spi: { sck: 'D3_A3_PA07_RXD_SCK', mosi: 'D4_A2_PA06_TXD_MOSI', miso: 'D2_A1_PA09_SCL_MISO', cs: 'D1_A0_PA02' },
    adcPins: ['D1_A0_PA02', 'D2_A1_PA09_SCL_MISO', 'D4_A2_PA06_TXD_MOSI', 'D3_A3_PA07_RXD_SCK'],
    gpioPins: ['D1_A0_PA02', 'D0_A4_PA08_SDA', 'D2_A1_PA09_SCL_MISO', 'D3_A3_PA07_RXD_SCK', 'D4_A2_PA06_TXD_MOSI'],
    maxPinMa: 7,
    maxTotalGpioMa: 65,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit Trinket M0 (3500) pinout (SAMD21 3.3 V, 5 GPIOs)',
  },
  'af-2010-pro-trinket-3-3v-12mhz': {
    id: 'af-2010-pro-trinket-3-3v-12mhz',
    name: 'Adafruit Pro Trinket 3.3V 12MHz',
    logicV: 3.3,
    v33Pin: '+3V3',
    v5Pin: 'VBUS',
    gndPins: ['GND'],
    i2c: { sda: 'A4', scl: 'A5' },
    spi: { sck: 'D13', mosi: 'D11', miso: 'D12', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    gpioPins: ['D3', 'D4', 'D5', 'D6', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 150,
    rail5Ma: 500,
    source: 'Adafruit Pro Trinket 3.3V (2010) pinout (ATmega328P, 3.3 V logic, 150 mA LDO)',
  },
  'af-2000-pro-trinket-5v-16mhz': {
    id: 'af-2000-pro-trinket-5v-16mhz',
    name: 'Adafruit Pro Trinket 5V 16MHz',
    logicV: 5,
    v33Pin: '+5V',
    v5Pin: '+5V',
    gndPins: ['GND'],
    i2c: { sda: 'A4', scl: 'A5' },
    spi: { sck: 'D13', mosi: 'D11', miso: 'D12', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    gpioPins: ['D3', 'D4', 'D5', 'D6', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 150,
    rail5Ma: 500,
    source: 'Adafruit Pro Trinket 5V (2000) pinout (ATmega328P, 5 V logic)',
  },
  'af-2590-metro-mini-328-v2': {
    id: 'af-2590-metro-mini-328-v2',
    name: 'Adafruit Metro Mini 328 V2',
    logicV: 5,
    v33Pin: '3.3V',
    v5Pin: '+5V',
    gndPins: ['GND', 'GND 2'],
    i2c: { sda: 'AD4/SDA', scl: 'AD5/SCL' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'SS' },
    adcPins: ['AD0', 'AD1', 'AD2', 'AD3', 'AD4/SDA', 'AD5/SCL'],
    gpioPins: ['IO2', 'IO3', 'IO4', 'IO5', 'IO6', 'IO7', 'IO8', 'IO9', 'SS', 'MOSI', 'MISO', 'SCK', 'AD0', 'AD1', 'AD2', 'AD3', 'AD4/SDA', 'AD5/SCL'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 150,
    rail5Ma: 500,
    source: 'Adafruit Metro Mini 328 V2 (2590) pinout (ATmega328P, 5 V default / 3.3 V rail)',
  },
  'af-2471-huzzah-esp8266': {
    id: 'af-2471-huzzah-esp8266',
    name: 'Adafruit HUZZAH ESP8266 Breakout',
    logicV: 3.3,
    v33Pin: '3.3V',
    v5Pin: 'VBAT',
    gndPins: ['GND', 'GND 2'],
    i2c: { sda: 'GPIO4', scl: 'GPIO5' },
    spi: { sck: 'GPIO14', mosi: 'GPIO13', miso: 'GPIO12', cs: 'GPIO15' },
    adcPins: ['ADC'],
    gpioPins: ['GPIO0', 'GPIO2', 'GPIO4', 'GPIO5', 'GPIO12', 'GPIO13', 'GPIO14', 'GPIO15', 'GPIO16'],
    maxPinMa: 12,
    maxTotalGpioMa: 80,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit HUZZAH ESP8266 Breakout (2471) pinout (3.3 V logic)',
  },
  'af-5800-qualia-s3-rgb666': {
    id: 'af-5800-qualia-s3-rgb666',
    name: 'Adafruit Qualia ESP32-S3 RGB666',
    logicV: 3.3,
    v33Pin: '3.3V',
    gndPins: ['GND'],
    i2c: { sda: 'A0', scl: 'A1' },
    spi: { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'CS' },
    adcPins: ['A0', 'A1'],
    gpioPins: ['A0', 'A1', 'CS', 'SCK', 'MOSI', 'MISO', 'TXD0'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 500,
    rail5Ma: 500,
    source: 'Adafruit Qualia ESP32-S3 RGB666 (5800) pinout (3.3 V logic)',
  },
  'sf-arduino-pro-mini': {
    id: 'sf-arduino-pro-mini',
    name: 'SparkFun Arduino Pro Mini 328',
    logicV: 3.3,
    v33Pin: 'VCC',
    v5Pin: 'RAW',
    gndPins: ['GND', 'GND 2'],
    i2c: { sda: 'A2', scl: 'A3' },
    spi: { sck: 'D13', mosi: 'D11', miso: 'D12', cs: 'D10' },
    adcPins: ['A0', 'A1', 'A2', 'A3'],
    gpioPins: ['D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'A0', 'A1', 'A2', 'A3'],
    maxPinMa: 20,
    maxTotalGpioMa: 150,
    rail33Ma: 150,
    rail5Ma: 500,
    source: 'SparkFun Arduino Pro Mini 328 3.3V pinout (ATmega328P, CC BY 4.0)',
  },
};

export const ADAFRUIT_DISPLAY_TABLE: Readonly<Record<string, DisplaySpec>> = {
  // --- Round & Rectangular SPI TFTs ---
  'af-6178-1-28-240x240-round-displ': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 45,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'TFTCS', dc: 'TFTDC', rst: 'TFTRST', lite: 'LITE' },
    optionalPins: ['+3V3', 'CARDCS'],
    source: 'Adafruit 6178 1.28in 240x240 Round IPS TFT (GC9A01, SPI, 3.3 V)',
  },
  'af-2088-1-44-inch-tft-breakout': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 45,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'TFTCS', dc: 'TFTDC', rst: 'RESET', lite: 'LITE' },
    optionalPins: ['+3V3', 'CARDCS'],
    source: 'Adafruit 2088 1.44in 128x128 TFT (ST7735R, SPI, 3.3 V)',
  },
  'af-3787-1-54inch-240x240-ips-tft': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 50,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'TFTCS', dc: 'TFTDC', rst: 'TFTRST', lite: 'LITE' },
    optionalPins: ['+3V3', 'CARDCS', 'TE'],
    source: 'Adafruit 3787 1.54in 240x240 IPS TFT (ST7789, SPI, 3.3 V)',
  },
  'af-5394-1-9in-320x170-tft': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 55,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'TFTCS', dc: 'TFTDC', rst: 'TFTRST', lite: 'LITE' },
    optionalPins: ['+3V3', 'CARDCS'],
    source: 'Adafruit 5394 1.9in 320x170 IPS TFT (ST7789, SPI, 3.3 V)',
  },
  'af-4311-2-0-inch-240x320-ips-tft': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 60,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCLK_5V', mosi: 'MOSI_5V', miso: 'MISO', cs: 'LCDCS_5V', dc: 'DC_5V', rst: 'RESET_5V', lite: 'BACKLIGHT' },
    optionalPins: ['3.3V', 'SDCS_5V'],
    source: 'Adafruit 4311 2.0in 240x320 IPS TFT (ST7789, SPI, 3.3 V)',
  },
  'af-4383-1-14-240x135-color-tft-s': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 40,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'TFTCS', dc: 'DC', rst: 'RST', lite: 'LIT' },
    optionalPins: ['3V', 'SDCS'],
    source: 'Adafruit 4383 1.14in 240x135 IPS TFT (ST7789, SPI, 3.3 V)',
  },
  'af-1590-ra8875-driver-board-for': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 60,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'CS', rst: 'RESET', lite: 'BACKLITE' },
    optionalPins: ['+3V3', 'WAIT', 'INT', 'Y+', 'Y-', 'X-', 'X+'],
    source: 'Adafruit 1590 RA8875 40-pin TFT Driver (SPI, 3.3 V)',
  },
  'af-3502-sharp-memory-display-1-3': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 5,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCLK', mosi: 'MOSI', cs: 'CS' },
    optionalPins: ['3.3V', 'DISP', 'EXTMODE', 'EXTIN'],
    source: 'Adafruit 3502 SHARP 1.3in Memory Display (SPI, 3.3 V)',
  },

  // --- E-Ink / ePaper ---
  'af-4086-2-13in-tri-color-eink-di': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 25,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCLK', mosi: 'MOSI', miso: 'MISO', cs: 'DISPCS', dc: 'DC', rst: 'RESET' },
    optionalPins: ['3.3V', 'SRAMCS', 'SDCS', 'BUSY', 'ENABLE'],
    source: 'Adafruit 4086 2.13in Tri-Color eInk Breakout (SPI, 3.3 V)',
  },
  'af-4196-1-54-tri-color-eink-epap': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 25,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCLK', mosi: 'MOSI', miso: 'MISO', cs: 'DISPCS', dc: 'DC', rst: 'RESET' },
    optionalPins: ['3.3V', 'SRAMCS', 'SDCS', 'BUSY', 'ENABLE'],
    source: 'Adafruit 4196 1.54in eInk Breakout SSD1681 (SPI, 3.3 V)',
  },
  'af-6366-2-13in-eink-breakout-rev': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 25,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCLK', mosi: 'MOSI', miso: 'MISO', cs: 'DISPCS', dc: 'DC', rst: 'RESET' },
    optionalPins: ['3.3V', 'SRAMCS', 'SDCS', 'BUSY', 'ENABLE'],
    source: 'Adafruit 6366 2.13in Tri-Color eInk Rev D (SPI, 3.3 V)',
  },

  // --- OLED ---
  'af-4741-grayscale-1-5-128x128-ol': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 40,
    i2cAddress: 0x3d,
    pins: { power: 'VCC', gnd: 'GND', sda: 'SDA', scl: 'SCL', rst: 'RST_5.0V' },
    optionalPins: ['3.3V', 'DC/SA0_5.0V', 'CS_5.0V'],
    source: 'Adafruit 4741 1.5in 128x128 Grayscale OLED SSD1327 (I2C 0x3D, 3.3 V)',
  },

  // --- Alphanumeric, 7-Segment & LED Matrix Backpacks (HT16K33 I2C 0x70) ---
  'af-1911-0-54-quad-alphanumeric-b': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 45,
    i2cAddress: 0x70,
    pins: { power: 'V+', power2: 'VDDIO', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    optionalPins: [],
    source: 'Adafruit 1911 0.54in Quad Alphanumeric Backpack (HT16K33 I2C 0x70, 3.3 V)',
  },
  'af-1910-14-segment-led-alphanume': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 45,
    i2cAddress: 0x70,
    pins: { power: 'VDD', power2: 'VI2C', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    optionalPins: [],
    source: 'Adafruit 1910 14-Segment Alphanumeric Backpack (HT16K33 I2C 0x70, 3.3 V)',
  },
  'af-1271-seven-segment-led-backpa': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 50,
    i2cAddress: 0x70,
    pins: { power: 'VDD', power2: 'VCCIO', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    optionalPins: [],
    source: 'Adafruit 1271 1.2in 7-Segment LED Backpack (HT16K33 I2C 0x70)',
  },
  'af-870-mini-8x8-led-matrix-back': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 40,
    i2cAddress: 0x70,
    pins: { power: 'VDD', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    optionalPins: [],
    source: 'Adafruit 870 Mini 8x8 LED Matrix Backpack (HT16K33 I2C 0x70, 3.3 V)',
  },
  'af-1048-1-2-inch-8x8-led-matrix': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 50,
    i2cAddress: 0x70,
    pins: { power: 'VDD', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    optionalPins: [],
    source: 'Adafruit 1048 1.2in 8x8 LED Matrix Backpack (HT16K33 I2C 0x70)',
  },

  // --- NeoPixel Driver BFF ---
  'af-5645-neopixel-driver-bff': {
    interface: 'neopixel',
    supplyV: 5,
    drawMa: 60,
    pins: { power: '+5V', gnd: 'GND', din: 'A3' },
    optionalPins: ['3V', 'MOSI', 'MISO', 'SCK', 'RX', 'NEOPIXEL', 'A0', 'A1', 'A2', 'SDA', 'SCL', 'TX'],
    source: 'Adafruit 5645 NeoPixel Driver BFF (5 V, A3 default DIN + 330 ohm)',
  },
};

function i2cSensor(
  power: string,
  gnd: string,
  sda: string,
  scl: string,
  i2cAddress: number,
  drawMa: number,
  source: string,
): SensorSpec {
  return {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa,
    i2cAddress,
    pins: { power, gnd, sda, scl },
    source,
  };
}

export const ADAFRUIT_SENSOR_TABLE: Readonly<Record<string, SensorSpec>> = {
  // --- Environment: temp, humidity, pressure, gas ---
  'af-2652-bme280': i2cSensor('VCC', 'GND', 'SDI/SDA', 'SCK/SCL', 0x77, 2, 'Adafruit 2652 BME280 Temp/Humidity/Pressure (I2C 0x77, 3.3 V)'),
  'af-3660-bme680': i2cSensor('VCC', 'GND', 'SDI/SDA', 'SCK/SCL', 0x77, 12, 'Adafruit 3660 BME680 Temp/Humidity/Pressure/Gas (I2C 0x77, 3.3 V)'),
  'af-3966-bmp388': i2cSensor('VCC', 'GND', 'SDI/SDA', 'SCK/SCL', 0x77, 2, 'Adafruit 3966 BMP388 Barometric Pressure (I2C 0x77, 3.3 V)'),
  'af-4816-bmp390': i2cSensor('VCC', 'GND', 'SDI/SDA', 'SCK/SCL', 0x77, 2, 'Adafruit 4816 BMP390 Barometric Pressure (I2C 0x77, 3.3 V)'),
  'af-6413-bmp585-temperature-and-p': i2cSensor('VCC', 'GND', 'SDI/SDA', 'SCK/SCL', 0x47, 2, 'Adafruit 6413 BMP585 Pressure Sensor (I2C 0x47, 3.3 V)'),
  'af-4494-dps310-precision-baromet': i2cSensor('VCC', 'GND', 'SDI/SDA', 'SCK/SCL', 0x77, 2, 'Adafruit 4494 DPS310 Barometric Pressure (I2C 0x77, 3.3 V)'),
  'af-6067-lps28-pressure-sensor': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x5c, 2, 'Adafruit 6067 LPS28 Pressure Sensor (I2C 0x5C, 3.3 V)'),
  'af-1893-mpl3115a2-i2c-barometric': i2cSensor('VIN', 'GND', 'SDA', 'SCL', 0x60, 2, 'Adafruit 1893 MPL3115A2 Barometric Altimeter (I2C 0x60, 3.3 V)'),
  'af-3965-mprls-sensor-breakout': i2cSensor('VIN', 'GND', 'SDA', 'SCL', 0x18, 5, 'Adafruit 3965 MPRLS Ported Pressure Sensor (I2C 0x18, 3.3 V)'),
  'af-4566-aht20-temperature-and-hu': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x38, 2, 'Adafruit 4566 AHT20 Temp/Humidity (I2C 0x38, 3.3 V)'),
  'af-2857-sht31-d': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x44, 2, 'Adafruit 2857 SHT31-D Temp/Humidity (I2C 0x44, 3.3 V)'),
  'af-4885-sht4x': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x44, 2, 'Adafruit 4885 SHT40/SHT4x Temp/Humidity (I2C 0x44, 3.3 V)'),
  'af-4636-shtc3-stemma-qt': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x70, 2, 'Adafruit 4636 SHTC3 Temp/Humidity (I2C 0x70, 3.3 V)'),
  'af-4089-adt7410-temperature-sens': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x48, 2, 'Adafruit 4089 ADT7410 High-Accuracy Temp (I2C 0x48, 3.3 V)'),
  'af-5027-mcp9808': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x18, 2, 'Adafruit 5027 MCP9808 Precision Temp (I2C 0x18, 3.3 V)'),
  'af-6403-mlx90632-fir-remote-temp': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x3a, 3, 'Adafruit 6403 MLX90632 FIR Remote Temp (I2C 0x3A, 3.3 V)'),
  'af-4469-mlx90640-thermal-camera': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x33, 25, 'Adafruit 4469 MLX90640 24x32 IR Thermal Camera (I2C 0x33, 3.3 V)'),
  'af-4867-scd30': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x61, 40, 'Adafruit 4867 SCD30 NDIR CO2 Sensor (I2C 0x61, 3.3 V)'),
  'af-5187-scd4x': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x62, 45, 'Adafruit 5187 SCD40/SCD41 CO2 Sensor (I2C 0x62, 3.3 V)'),
  'af-4829-sgp40': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x59, 5, 'Adafruit 4829 SGP40 VOC Gas Sensor (I2C 0x59, 3.3 V)'),
  'af-5606-ens160-mox-gas-sensor-sc': i2cSensor('VCC', 'GND', 'SDA/MOSI', 'SCL/SCK', 0x53, 30, 'Adafruit 5606 ENS160 MOX Gas Sensor (I2C 0x53, 3.3 V)'),
  'af-6431-ens161-mox-gas-sensor': i2cSensor('VCC', 'GND', 'SDA/MOSI', 'SCL/SCK', 0x53, 30, 'Adafruit 6431 ENS161 MOX Gas Sensor (I2C 0x53, 3.3 V)'),
  'af-4632-pmsa003i-air-quality-bre': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x12, 80, 'Adafruit 4632 PMSA003I Particulate Air Quality (I2C 0x12, 3.3 V)'),
  'af-5964-sen54-or-sen55-adapter-b': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x69, 60, 'Adafruit 5964 SEN54/SEN55 Adapter (I2C 0x69, 3.3 V)'),
  'af-6331-sen6x-breakout': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x6b, 60, 'Adafruit 6331 SEN6x Air Quality Breakout (I2C 0x6B, 3.3 V)'),

  // --- 1-Wire & single-wire digital temp/humidity sensors ---
  'kc-ds18b20': {
    interface: 'onewire',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VDD', gnd: 'GND', data: 'DQ' },
    source: 'Maxim/ADI DS18B20 1-Wire Temperature Sensor (TO-92, 4.7 kOhm pull-up on DQ)',
  },
  'kc-dht11': {
    interface: 'onewire',
    supplyV: 3.3,
    drawMa: 3,
    pins: { power: 'VCC', gnd: 'GND', data: 'DATA' },
    source: 'Aosong DHT11 Temp/Humidity Sensor (single-wire DATA with 4.7 kOhm pull-up)',
  },

  // --- Light, Color, IR Presence (PIR-class) ---
  'af-5378-veml7700-stemma-qt': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x10, 1, 'Adafruit 5378 VEML7700 Lux Light Sensor (I2C 0x10, 3.3 V)'),
  'af-6335-opt4048-xyz-color-sensor': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x44, 2, 'Adafruit 6335 OPT4048 XYZ Color/Light Sensor (I2C 0x44, 3.3 V)'),
  'af-4698-as7341': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x39, 5, 'Adafruit 4698 AS7341 10-Channel Light/Color Sensor (I2C 0x39, 3.3 V)'),
  'af-3595-apds9960-proximity-senso': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x39, 5, 'Adafruit 3595 APDS9960 Proximity/Light/Gesture (I2C 0x39, 3.3 V)'),
  'af-5810-vcnl4020-proximity-and-l': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x13, 5, 'Adafruit 5810 VCNL4020 Proximity & Light (I2C 0x13, 3.3 V)'),
  'af-6064-vcnl4200-long-distance-i': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x51, 10, 'Adafruit 6064 VCNL4200 IR Proximity & Light (I2C 0x51, 3.3 V)'),
  'af-6426-sths34pf80-ir-presence-m': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x5a, 1, 'Adafruit 6426 STHS34PF80 IR Presence/Motion Sensor (I2C 0x5A, 3.3 V)'),

  // --- Distance (Time of Flight) ---
  'af-3967-vl53l1x': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x29, 20, 'Adafruit 3967 VL53L1X Time-of-Flight Distance Sensor (I2C 0x29, 3.3 V)'),
  'af-5396-vl53l4cd': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x29, 20, 'Adafruit 5396 VL53L4CD Time-of-Flight Distance Sensor (I2C 0x29, 3.3 V)'),
  'af-3316-vl6180-time-of-flight-se': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x29, 15, 'Adafruit 3316 VL6180X Time-of-Flight Distance Sensor (I2C 0x29, 3.3 V)'),

  // --- Motion, IMU, Magnetometer, Magnetic Angle ---
  'af-4097-adxl343-rev-b': i2cSensor('VIN', 'GND', 'SDA/SDIO', 'SCL', 0x53, 1, 'Adafruit 4097 ADXL343 3-Axis Accelerometer (I2C 0x53, 3.3 V)'),
  'af-4097-adxl343-stemma-qt': i2cSensor('VCC', 'GND', 'SDA/SDIO', 'SCL', 0x53, 1, 'Adafruit 4097 ADXL343 STEMMA QT Accelerometer (I2C 0x53, 3.3 V)'),
  'af-2809-lis3dh-triple-axis-accel': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x18, 1, 'Adafruit 2809 LIS3DH 3-Axis Accelerometer (I2C 0x18, 3.3 V)'),
  'af-4479-lis3mdl-triple-axis-magn': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x1c, 2, 'Adafruit 4479 LIS3MDL 3-Axis Magnetometer (I2C 0x1C, 3.3 V)'),
  'af-4344-msa301': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x26, 1, 'Adafruit 4344 MSA301 3-Axis Accelerometer (I2C 0x26, 3.3 V)'),
  'af-4646-bno055-stemma-qt': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x28, 15, 'Adafruit 4646 BNO055 9-DOF Absolute Orientation IMU (I2C 0x28, 3.3 V)'),
  'af-4754-bno085-9-dof-orientation': i2cSensor('VCC', 'GND', 'SDA/MISO/TX', 'SCL/SCK/RX', 0x4a, 15, 'Adafruit 4754 BNO085 9-DOF Orientation IMU (I2C 0x4A, 3.3 V)'),
  'af-5543-lsm6ds3tr-c-lis3mdl-prec': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x6a, 5, 'Adafruit 5543 LSM6DS3TR-C + LIS3MDL 9-DOF IMU (I2C 0x6A/0x1C, 3.3 V)'),
  'af-4517-precision-9-dof-lis3mdl': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x6a, 5, 'Adafruit 4517 LSM6DSOX + LIS3MDL 9-DOF IMU (I2C 0x6A/0x1C, 3.3 V)'),
  'af-4022-mlx90393': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x0c, 3, 'Adafruit 4022 MLX90393 Wide-Range Magnetometer (I2C 0x0C, 3.3 V)'),
  'af-5579-triple-axis-magnetometer': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x30, 2, 'Adafruit 5579 MMC5603 3-Axis Magnetometer (I2C 0x30, 3.3 V)'),
  'af-6388-qmc5883p-triple-axis-mag': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x2c, 2, 'Adafruit 6388 QMC5883P 3-Axis Magnetometer (I2C 0x2C, 3.3 V)'),
  'af-6357-as5600-magnetic-angle-se': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x36, 7, 'Adafruit 6357 AS5600 Magnetic Angle Sensor (I2C 0x36, 3.3 V)'),

  // --- Touch & Input Sensors ---
  'af-1982-mpr121': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x5a, 2, 'Adafruit 1982 MPR121 12-Key Capacitive Touch (I2C 0x5A, 3.3 V)'),
  'af-5423-tsc2007': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x48, 2, 'Adafruit 5423 TSC2007 I2C Resistive Touch (I2C 0x48, 3.3 V)'),
  'af-4991-i2c-qt-rotary-encoder': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x36, 3, 'Adafruit 4991 I2C QT Rotary Encoder (I2C 0x36, 3.3 V)'),
  'af-5740-ano-rotary-encoder-to-i2': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x49, 3, 'Adafruit 5740 ANO Rotary Encoder I2C (I2C 0x49, 3.3 V)'),
  'af-5743-mini-i2c-stemma-qt-gamep': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x50, 5, 'Adafruit 5743 Mini I2C STEMMA QT Gamepad (I2C 0x50, 3.3 V)'),
  'af-4836-wii-nunchuck-breakout-ad': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x52, 5, 'Adafruit 4836 Wii Nunchuck I2C Adapter (I2C 0x52, 3.3 V)'),
  'af-1374-at42qt1010-standalone-mo': {
    interface: 'digital',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VDD', gnd: 'GND', data: 'OUT' },
    source: 'Adafruit 1374 AT42QT1010 Capacitive Touch Sensor (digital OUT, 3.3 V)',
  },
  'af-5913-stemma-reflective-photo': {
    interface: 'digital',
    supplyV: 3.3,
    drawMa: 15,
    pins: { power: 'VIN', gnd: 'GND', data: 'SIGNAL' },
    source: 'Adafruit 5913 TCRT1000 Reflective Photo Interrupt Sensor (digital SIGNAL, 3.3 V)',
  },
  'af-5939-tsmp96000-code-learning': {
    interface: 'digital',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VIN', gnd: 'GND', data: 'SIGNAL' },
    source: 'Adafruit 5939 TSMP96000 IR Remote Receiver (digital SIGNAL, 3.3 V)',
  },
  'af-512-analog-2-axis-joystick': {
    interface: 'joystick',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'VCC', gnd: 'GND', x: 'XOUT', y: 'YOUT', sw: 'SWITCH' },
    source: 'Adafruit 512 Analog 2-Axis Joystick (XOUT/YOUT to ADC, SWITCH to GPIO)',
  },

  // --- Power Monitors, ADCs, RFID & GPS (I2C) ---
  'af-1085-ads1115-16-bit-adc': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x48, 2, 'Adafruit 1085 ADS1115 16-Bit 4-Channel ADC (I2C 0x48, 3.3 V)'),
  'af-6494-ads7128-8-channel-adc-an': i2cSensor('DVDD', 'GND', 'SDA', 'SCL', 0x10, 2, 'Adafruit 6494 ADS7128 8-Channel ADC (I2C 0x10, 3.3 V)'),
  'af-4538-nau7802-breakout-rev-c': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x2a, 5, 'Adafruit 4538 NAU7802 24-Bit Load Cell ADC (I2C 0x2A, 3.3 V)'),
  'af-904-ina219-stemma-qt': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x40, 2, 'Adafruit 904 INA219 High-Side Current Sensor (I2C 0x40, 3.3 V)'),
  'af-5832-ina228-i2c-power-monitor': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x40, 2, 'Adafruit 5832 INA228 I2C Power Monitor (I2C 0x40, 3.3 V)'),
  'af-6340-ina237-85v-10a-16-bit-dc': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x40, 2, 'Adafruit 6340 INA237 Current/Power Monitor (I2C 0x40, 3.3 V)'),
  'af-6062-ina3221-triple-0-26-vdc': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x40, 2, 'Adafruit 6062 INA3221 Triple Power Monitor (I2C 0x40, 3.3 V)'),
  'af-4712-lc709203f-fuel-gauge-and': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x0b, 1, 'Adafruit 4712 LC709203F LiPo Fuel Gauge (I2C 0x0B, 3.3 V)'),
  'af-4701-st25dv16-i2c-rfid-eeprom': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x53, 2, 'Adafruit 4701 ST25DV16 I2C RFID/NFC Tag (I2C 0x53, 3.3 V)'),
  'af-4415-pa1010d-mini-gps-module': i2cSensor('VCC', 'GND', 'SDA', 'SCL', 0x10, 30, 'Adafruit 4415 PA1010D Mini GPS Module (I2C 0x10, 3.3 V)'),
};

export const AUDIO_TABLE: Readonly<Record<string, AudioSpec>> = {
  'af-3006-max98357a-amplifier': {
    interface: 'i2s',
    supplyV: 5,
    drawMa: 150,
    pins: { power: 'VIN', gnd: 'GND', bclk: 'BCLK', ws: 'LRCLK', din: 'DIN' },
    source: 'Adafruit 3006 MAX98357A I2S 3W Class D Amplifier (5 V, BCLK/LRCLK/DIN)',
  },
  'af-5769-audio-bff': {
    interface: 'i2s',
    supplyV: 5,
    drawMa: 120,
    pins: { power: '+5V', gnd: 'GND', bclk: 'BCLK', ws: 'LRCLK', din: 'DIN' },
    source: 'Adafruit 5769 Audio BFF MAX98357A (5 V, I2S BCLK/LRCLK/DIN)',
  },
  'af-6250-pcm510x-i2s-dac': {
    interface: 'i2s',
    supplyV: 3.3,
    drawMa: 25,
    pins: { power: 'VIN', gnd: 'AGND', bclk: 'BITCLK_IN', ws: 'WORDSEL_IN', din: 'DATA_IN' },
    source: 'Adafruit 6250 PCM510x I2S Stereo DAC (3.3 V, BITCLK/WORDSEL/DATA)',
  },
  'af-6309-tlv320dac3100-i2s-dac': {
    interface: 'i2s',
    supplyV: 3.3,
    drawMa: 45,
    i2cAddress: 0x18,
    pins: { power: 'VIN', gnd: 'AGND', bclk: 'BITCLK_IN', ws: 'WORDSEL_IN', din: 'DATA_IN', sda: 'SDA', scl: 'SCL' },
    source: 'Adafruit 6309 TLV320DAC3100 I2S DAC + Amp (I2C 0x18 + I2S, 3.3 V)',
  },
  'af-987-max98306-stereo-3-7w-cla': {
    interface: 'analog-amp',
    supplyV: 5,
    drawMa: 180,
    pins: { power: 'VDD', gnd: 'GND', inPos: 'IN_LEFT+', inNeg: 'IN_LEFT-', enable: 'SHUTDOWN' },
    source: 'Adafruit 987 MAX98306 Stereo 3.7W Class D Amplifier (5 V, SHUTDOWN high)',
  },
  'af-2341-audio-fx-mini-sound-boar': {
    interface: 'trigger',
    supplyV: 5,
    drawMa: 50,
    pins: { power: 'VIN', gnd: 'GND', trig: 'GPIO0_0' },
    source: 'Adafruit 2341 Audio FX Mini Sound Board (5 V, active-low GPIO trigger)',
  },
};

export const DRIVER_TABLE: Readonly<Record<string, DriverSpec>> = {
  'af-3190-drv8871': {
    interface: 'hbridge',
    supplyV: 5,
    motorV: 5,
    drawMa: 150,
    pins: { power: 'VMOTOR', gnd: 'GND', in1: 'IN1', in2: 'IN2' },
    source: 'Adafruit 3190 DRV8871 H-Bridge DC Motor Driver (IN1/IN2 PWM, VMOTOR 5 V)',
  },
  'af-2305-drv2605l': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 60,
    i2cAddress: 0x5a,
    pins: { power: 'VIN', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    source: 'Adafruit 2305 DRV2605L Haptic Motor Controller (I2C 0x5A, 3.3 V)',
  },
  'af-6109-a4988-stepper-motor-driv': {
    interface: 'stepper',
    supplyV: 3.3,
    motorV: 5,
    drawMa: 150,
    pins: { power: 'VDD', motorPower: 'VMOTOR', gnd: 'GND', step: 'STEP', dir: 'DIR', enableHigh: ['RESET', 'SLEEP'], enableLow: ['ENABLE'] },
    source: 'Adafruit 6109 A4988 Stepper Motor Driver (STEP/DIR, RESET+SLEEP high, ENABLE low)',
  },
  'af-6121-tmc2209-stepper-motor-dr': {
    interface: 'stepper',
    supplyV: 3.3,
    motorV: 5,
    drawMa: 150,
    pins: { power: 'VDD', motorPower: 'VMOTOR', gnd: 'GND', step: 'STEP', dir: 'DIR', enableLow: ['ENABLE'] },
    source: 'Adafruit 6121 TMC2209 Stepper Motor Driver (STEP/DIR, ENABLE low)',
  },
  'af-6353-stspin220-stepper-motor': {
    interface: 'stepper',
    supplyV: 3.3,
    motorV: 5,
    drawMa: 120,
    pins: { power: 'VDD', motorPower: 'VMOTOR', gnd: 'GND', step: 'STEP', dir: 'DIR', enableHigh: ['ENABLE', 'RESET'] },
    source: 'Adafruit 6353 STSPIN220 Stepper Motor Driver (STEP/DIR, ENABLE+RESET high)',
  },
  'af-5648-mosfet-driver-stemma-bre': {
    interface: 'mosfet',
    supplyV: 5,
    drawMa: 50,
    pins: { power: 'VIN', gnd: 'GND', sig: 'SIGNAL' },
    source: 'Adafruit 5648 MOSFET Driver Breakout (SIGNAL from GPIO, 5 V VIN)',
  },
  'af-815-16-channel-12-bit-pwm-se': {
    interface: 'i2c',
    supplyV: 3.3,
    motorV: 5,
    drawMa: 80,
    i2cAddress: 0x40,
    pins: { power: 'VCC', motorPower: '5.0V', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    source: 'Adafruit 815 PCA9685 16-Channel PWM/Servo Driver (I2C 0x40, 3.3 V logic + 5 V servo rail)',
  },
  'af-6318-i2c-to-8-channel-solenoi': {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa: 30,
    i2cAddress: 0x20,
    pins: { power: 'VCC', gnd: 'GND', sda: 'SDA', scl: 'SCL' },
    source: 'Adafruit 6318 I2C 8-Channel Solenoid Driver (MCP23017 I2C 0x20, 3.3 V)',
  },
  'af-6354-tps61169-constant-curren': {
    interface: 'mosfet',
    supplyV: 5,
    drawMa: 60,
    pins: { power: 'VIN', gnd: 'GND', sig: 'PWM' },
    source: 'Adafruit 6354 TPS61169 Constant-Current LED Boost Driver (PWM from GPIO, 5 V VIN)',
  },
};

function i2cMod(
  power: string,
  gnd: string,
  sda: string,
  scl: string,
  i2cAddress: number | undefined,
  drawMa: number,
  source: string,
): ModuleSpec {
  return {
    interface: 'i2c',
    supplyV: 3.3,
    drawMa,
    i2cAddress,
    pins: { power, gnd, sda, scl },
    source,
  };
}

export const MODULE_TABLE: Readonly<Record<string, ModuleSpec>> = {
  'af-3013-ds3231': i2cMod('Vin', 'GND', 'SDA', 'SCL', 0x68, 2, 'Adafruit 3013 DS3231 Precision RTC (I2C 0x68, 3.3 V)'),
  'af-5188-ds3231-stemma-qt': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x68, 2, 'Adafruit 5188 DS3231 STEMMA QT RTC (I2C 0x68, 3.3 V)'),
  'af-4286-ds3502': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x28, 2, 'Adafruit 4286 DS3502 I2C Digital Potentiometer (I2C 0x28, 3.3 V)'),
  'af-4756-ltc4311-i2c-extender': i2cMod('VCC', 'GND', 'SDA', 'SCL', undefined, 5, 'Adafruit 4756 LTC4311 Active I2C Terminator/Extender (3.3 V)'),
  'af-4808-emc2101': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x4c, 3, 'Adafruit 4808 EMC2101 I2C Fan Controller (I2C 0x4C, 3.3 V)'),
  'af-4886-aw9523': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x58, 10, 'Adafruit 4886 AW9523 16-Channel GPIO/LED Expander (I2C 0x58, 3.3 V)'),
  'af-4918-tca8418-keypad-matrix-an': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x34, 3, 'Adafruit 4918 TCA8418 Keypad Matrix Controller (I2C 0x34, 3.3 V)'),
  'af-4980-neokey-1x4-qt-i2c': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x30, 30, 'Adafruit 4980 NeoKey 1x4 QT I2C Key Switch Breakout (I2C 0x30, 3.3 V)'),
  'af-5146-24lc32-i2c-eeprom-breako': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x50, 2, 'Adafruit 5146 24LC32 32 Kbit I2C EEPROM (I2C 0x50, 3.3 V)'),
  'af-5201-is31fl3741': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x30, 35, 'Adafruit 5201 IS31FL3741 13x9 RGB LED Matrix (I2C 0x30, 3.3 V)'),
  'af-5295-neoslider': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x30, 25, 'Adafruit 5295 NeoSlider I2C Slide Potentiometer (I2C 0x30, 3.3 V)'),
  'af-5346-mcp23017-stemma-qt': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x20, 5, 'Adafruit 5346 MCP23017 16-Bit I2C GPIO Expander (I2C 0x20, 3.3 V)'),
  'af-5625-qwiic-stemma-qt-5-port-h': i2cMod('VCC', 'GND', 'SDA', 'SCL', undefined, 0, 'Adafruit 5625 STEMMA QT / Qwiic 5-Port I2C Hub (passive)'),
  'af-5626-pca9548-8-channel-stemma': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x70, 2, 'Adafruit 5626 PCA9548 8-Channel I2C Multiplexer (I2C 0x70, 3.3 V)'),
  'af-5663-pca9546-4-channel-i2c-mu': i2cMod('VCC', 'GND', 'INPUTSDA', 'INPUTSCL', 0x70, 2, 'Adafruit 5663 PCA9546 4-Channel I2C Multiplexer (I2C 0x70, 3.3 V)'),
  'af-5664-pca9546-4-channel-stemma': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x70, 2, 'Adafruit 5664 PCA9546 STEMMA QT I2C Multiplexer (I2C 0x70, 3.3 V)'),
  'af-5766-neodriver-stemma-qt': i2cMod('VIN', 'GND', 'SDA', 'SCL', 0x60, 20, 'Adafruit 5766 NeoDriver I2C-to-NeoPixel (I2C 0x60, 3.3 V)'),
  'af-6223-dac7578-breakout': i2cMod('VCC', 'GND', 'SDA', 'SCL', 0x4c, 5, 'Adafruit 6223 DAC7578 8-Channel 12-Bit I2C DAC (I2C 0x4C, 3.3 V)'),
  'af-5807-husb238-usb-c-pd-breakou': i2cMod('VOUT', 'GND', 'SDA', 'SCL', 0x08, 5, 'Adafruit 5807 HUSB238 USB-C PD Controller (I2C 0x08, 3.3 V/5 V)'),
  'af-4471-mcp2221a-usb-to-gpio-adc': i2cMod('+3V3', 'GND', 'SDA', 'SCL', undefined, 15, 'Adafruit 4471 MCP2221A USB-to-I2C/GPIO Breakout (3.3 V)'),
  'af-6348-wiz5500-ethernet-co-proc': {
    interface: 'spi',
    supplyV: 3.3,
    drawMa: 130,
    pins: { power: 'VIN', gnd: 'GND', sck: 'SCK', mosi: 'MOSI', miso: 'MISO_MCU', cs: 'CS', rst: 'RST' },
    source: 'Adafruit 6348 Wiz5500 Ethernet Co-Processor (SPI, 3.3 V)',
  },
  'af-5221-ano-rotary-navigation-en': {
    interface: 'nav-encoder',
    supplyV: 3.3,
    drawMa: 2,
    pins: { power: 'COMA', gnd: 'COMA', gnd2: 'COMB', inputs: ['ENC_A', 'ENC_B', 'SW1', 'SW2', 'SW3', 'SW4', 'SW5'] },
    source: 'Adafruit 5221 ANO Rotary Navigation Encoder (ENC_A/B + 5 directional switches, COMA/B to GND)',
  },
  'af-4978-neokey-mx-socket-breakou': {
    interface: 'neokey',
    supplyV: 5,
    drawMa: 30,
    pins: { power: 'VDD', gnd: 'GND', din: 'NEO_IN', sw: 'SWITCHA', swGnd: 'SWITCHC' },
    source: 'Adafruit 4978 NeoKey MX Socket Breakout (5 V NeoPixel + momentary key switch)',
  },
  'af-6332-sparkle-motion-stick': {
    interface: 'neopixel',
    supplyV: 5,
    drawMa: 60,
    pins: { power: '+5V', gnd: 'GND', din: 'S1' },
    source: 'Adafruit 6332 Sparkle Motion Stick (5 V, signal S1 via 330 ohm)',
  },
};

export const POWER_MODULE_TABLE: Readonly<Record<string, PowerModuleSpec>> = {
  'af-5993-usb-type-c-vertical-brea': {
    role: 'usbc',
    supplyV: 5,
    pins: { vout: 'VBUS', gnd: 'GND' },
    source: 'Adafruit 5993 USB-C Vertical Breakout (5 V VBUS, GND)',
  },
  'af-6106-bq25185-with-5v-boost-br': {
    role: 'boost',
    supplyV: 5,
    pins: { vout: '+5V', vbat: 'VBAT', gnd: 'GND' },
    source: 'Adafruit 6106 BQ25185 LiPo Charger + 5 V Boost (+5V, VBAT, GND)',
  },
  'af-6091-bq25185-usb-dc-solar-lit': {
    role: 'charger',
    supplyV: 5,
    pins: { vout: '5.0V', vbat: 'VBAT', gnd: 'GND' },
    source: 'Adafruit 6091 BQ25185 USB/DC/Solar LiPo Charger (5.0V, VBAT, GND)',
  },
  'af-6092-bq25185-with-3-3v-output': {
    role: 'charger',
    supplyV: 5,
    pins: { vout: 'VBUS', vbat: 'VBAT', gnd: 'GND' },
    source: 'Adafruit 6092 BQ25185 LiPo Charger with 3.3 V Buck (VBUS, VBAT, GND)',
  },
  'af-2124-pro-trinket-liion-lipoly': {
    role: 'charger',
    supplyV: 5,
    pins: { vout: 'VBUS', vbat: 'VBAT', gnd: 'GND' },
    source: 'Adafruit 2124 LiIon/LiPoly Backpack Charger (VBUS, VBAT, GND)',
  },
  'af-5397-lipoly-charger-bff-for-q': {
    role: 'charger',
    supplyV: 5,
    pins: { vout: '+5V', gnd: 'GND' },
    source: 'Adafruit 5397 LiPoly Charger BFF for QT Py (+5V, GND)',
  },
  'af-4654-tps61023': {
    role: 'boost-5v',
    supplyV: 5,
    pins: { vin: 'VIN', vout: 'VDD', gnd: 'GND', en: 'EN' },
    source: 'Adafruit 4654 TPS61023 MiniBoost 5 V (VIN, GND, VDD 5 V out)',
  },
  'af-4739-mpm3610-5v': {
    role: 'buck-5v',
    supplyV: 5,
    pins: { vin: 'VIN', vout: '5.0V', gnd: 'GND', en: 'EN' },
    source: 'Adafruit 4739 MPM3610 5 V Buck Converter (VIN, GND, 5.0V out)',
  },
  'af-1871-switched-20mm-coin-cell': {
    role: 'coin',
    supplyV: 3.3,
    pins: { vout: 'ON', gnd: 'GND' },
    source: 'Adafruit 1871 Switched 20 mm CR2032 Coin Cell Breakout (3 V, <= 20 mA)',
  },
  'af-1400-push-button-powerswitch': {
    role: 'powerswitch',
    supplyV: 5,
    pins: { vin: 'IN', vout: 'OUT', gnd: 'GND' },
    source: 'Adafruit 1400 Push-Button Power Switch (IN -> OUT on 5 V supply, GND)',
  },
};
