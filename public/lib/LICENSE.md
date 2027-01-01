# Licences for `public/lib/`

`index.json` and the `.bin` meshes in this folder are built by `tools/import_shelf.py` and `tools/import_parts.py`
from eight openly licensed sources listed below. Each part in `index.json` carries its own `credit` and `source`
fields. As a redistributed, adapted collection that includes CC BY-SA 4.0 KiCad parts, this folder is distributed
under **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**:
https://creativecommons.org/licenses/by-sa/4.0/legalcode

This applies to the files in this folder, not to the rest of the app's code. Keep this file next to them,
and keep the `credit` and `source` fields in `index.json`.

## 1. KiCad Official 3D Models
- Source: https://gitlab.com/kicad/libraries/kicad-packages3D
  - Local copy at commit `b8b3cfdfad88ba66f21002b3de51dc6f7d55ba5a` (`kicad-packages3D/...` in `source`)
  - Release `10.0.9`, commit `706ebf838b` (`kicad-packages3D@10.0.9/...` in `source`: 31 shelf parts missing from the
    October 2020 copy, `kc-pico-2-w`, and `kc-sw-slide-ck-os102011`)
- Copyright: the KiCad Library contributors
- Licence: CC BY-SA 4.0 with the KiCad design exception (http://kicad.org/libraries/license):

  > To the extent that the creation of electronic designs that use 'Licensed Material' can be considered to be
  > 'Adapted Material', then the copyright holder waives article 3 of the license with respect to these designs and
  > any generated files which use data provided as part of the 'Licensed Material'.

  A sculpture designed with these parts falls under that exception. Passing on this library as a collection does
  not: that stays under CC BY-SA 4.0 with attribution.
- Changes made: each STEP was turned into a triangle mesh (coarser than the original, colours kept), re-centred on
  its pins, and measured for pin ends, lead paths and lead thickness. `source` in `index.json` names the STEP.

## 2. KiCad Official Footprints and Tackjoint shelf
- Tackjoint `shelf.json` (CC BY-SA 4.0), using its KiCad group from https://gitlab.com/kicad/libraries/kicad-footprints
  at commit `a2aff252521d9e11c0b157b3d99c910e47f3ccfc`.
- KiCad Official Footprints release `10.0.9` (commit `eccfd9e539`, CC BY-SA 4.0 with the KiCad design exception):
  exact pad coordinates and model transforms read directly from `.kicad_mod` files for `kc-sw-push-6mm`,
  `kc-pico-2-w`, `kc-batteryholder-18650`, `kc-sw-slide-ck-os102011`, and `kc-adafruit-ssd1306`.
- Changes made here: pin positions replaced by the ones measured on the 3D model; parts whose pins could not be
  proven on the model left out.

## 3. Adafruit CAD Parts (`af-*`)
- Parts (202): `af-1048-1-2-inch-8x8-led-matrix`, `af-1085-ads1115-16-bit-adc`, `af-1143-micro-servo`,
  `af-1271-seven-segment-led-backpa`, `af-1374-at42qt1010-standalone-mo`, `af-1400-push-button-powerswitch`,
  `af-1455-12-channel-16-bit-pwm-le`, `af-1590-ra8875-driver-board-for`, `af-1871-switched-20mm-coin-cell`,
  `af-1893-mpl3115a2-i2c-barometric`, `af-1904-microlipo-usb`, `af-1910-14-segment-led-alphanume`,
  `af-1911-0-54-quad-alphanumeric-b`, `af-1982-mpr121`, `af-2000-pro-trinket-5v-16mhz`,
  `af-2010-pro-trinket-3-3v-12mhz`, `af-2088-1-44-inch-tft-breakout`, `af-2090-tft-2-8`,
  `af-2124-pro-trinket-liion-lipoly`, `af-2305-drv2605l`, `af-2341-audio-fx-mini-sound-boar`,
  `af-2465-powerboost-1000c`, `af-2471-huzzah-esp8266`, `af-2590-metro-mini-328-v2`, `af-2652-bme280`,
  `af-2809-lis3dh-triple-axis-accel`, `af-2821-feather-huzzah-esp8266`, `af-2857-sht31-d`,
  `af-2995-feather-m0-bluefruit-le`, `af-3006-max98357a-amplifier`, `af-3010-feather-m0-winc1500`,
  `af-3013-ds3231`, `af-3178-feather-m0-rfm9x-lora`, `af-3190-drv8871`, `af-3316-vl6180-time-of-flight-se`,
  `af-3403-feather-m0-express`, `af-3405-huzzah32-esp32-feather`, `af-3500-trinket-m0`,
  `af-3502-sharp-memory-display-1-3`, `af-3595-apds9960-proximity-senso`, `af-3660-bme680`,
  `af-3727-itsy-bitsy-m0-express`, `af-3787-1-54inch-240x240-ips-tft`, `af-3800-itsybitsy-m4`,
  `af-3857-feather-m4-express`, `af-3965-mprls-sensor-breakout`, `af-3966-bmp388`, `af-3967-vl53l1x`,
  `af-4022-mlx90393`, `af-4062-feather-nrf52`, `af-4086-2-13in-tri-color-eink-di`,
  `af-4089-adt7410-temperature-sens`, `af-4090-usbc-breakout`, `af-4097-adxl343-rev-b`,
  `af-4097-adxl343-stemma-qt`, `af-4196-1-54-tri-color-eink-epap`, `af-4286-ds3502`,
  `af-4311-2-0-inch-240x320-ips-tft`, `af-4313-tft-1-3`, `af-4344-msa301`, `af-4383-1-14-240x135-color-tft-s`,
  `af-4410-microlipo-usbc`, `af-4415-pa1010d-mini-gps-module`, `af-4440-oled-0-91`,
  `af-4469-mlx90640-thermal-camera`, `af-4471-mcp2221a-usb-to-gpio-adc`, `af-4479-lis3mdl-triple-axis-magn`,
  `af-4481-itsybitsy-nrf52`, `af-4494-dps310-precision-baromet`, `af-4516-feather-nrf52840-sense`,
  `af-4517-precision-9-dof-lis3mdl`, `af-4538-nau7802-breakout-rev-c`, `af-4566-aht20-temperature-and-hu`,
  `af-4600-qtpy-samd21`, `af-4632-pmsa003i-air-quality-bre`, `af-4636-shtc3-stemma-qt`,
  `af-4646-bno055-stemma-qt`, `af-4654-tps61023`, `af-4698-as7341`, `af-4701-st25dv16-i2c-rfid-eeprom`,
  `af-4712-lc709203f-fuel-gauge-and`, `af-4739-mpm3610-5v`, `af-4741-grayscale-1-5-128x128-ol`,
  `af-4754-bno085-9-dof-orientation`, `af-4756-ltc4311-i2c-extender`, `af-4808-emc2101`, `af-4816-bmp390`,
  `af-4829-sgp40`, `af-4836-wii-nunchuck-breakout-ad`, `af-4867-scd30`, `af-4884-feather-rp2040`,
  `af-4885-sht4x`, `af-4886-aw9523`, `af-4888-itsybitsy-rp2040`, `af-4900-qt-py-rp2040`, `af-4903-iso1540`,
  `af-4918-tca8418-keypad-matrix-an`, `af-4978-neokey-mx-socket-breakou`, `af-4980-neokey-1x4-qt-i2c`,
  `af-4991-i2c-qt-rotary-encoder`, `af-5027-mcp9808`, `af-512-analog-2-axis-joystick`,
  `af-5146-24lc32-i2c-eeprom-breako`, `af-5187-scd4x`, `af-5188-ds3231-stemma-qt`, `af-5201-is31fl3741`,
  `af-5217-eyelights-led-glasses-dr`, `af-5221-ano-rotary-navigation-en`, `af-5295-neoslider`,
  `af-5300-esp32-s2-tft-feather`, `af-5302-kb2040`, `af-5303-feather-esp32-s2`, `af-5323-esp32-s3-feather`,
  `af-5325-qt-py-esp32-s2`, `af-5346-mcp23017-stemma-qt`, `af-5378-veml7700-stemma-qt`,
  `af-5394-1-9in-320x170-tft`, `af-5395-qt-py-esp32-pico`, `af-5396-vl53l4cd`,
  `af-5397-lipoly-charger-bff-for-q`, `af-5400-esp32-feather-v2`, `af-5405-qtpy-esp32c3`, `af-5423-tsc2007`,
  `af-5426-qtpy-esp32-s3`, `af-5483-esp32-s3-tft-feather`, `af-5543-lsm6ds3tr-c-lis3mdl-prec`,
  `af-5579-triple-axis-magnetometer`, `af-5606-ens160-mox-gas-sensor-sc`, `af-562-pot-10k`,
  `af-5625-qwiic-stemma-qt-5-port-h`, `af-5626-pca9548-8-channel-stemma`, `af-5644-tps61040-12v-boost-conve`,
  `af-5645-neopixel-driver-bff`, `af-5646-neopixel-5x5`, `af-5648-mosfet-driver-stemma-bre`,
  `af-5649-qt-3v-to-5v-level-booste`, `af-5650-feather-rp2040-scorpio`, `af-5663-pca9546-4-channel-i2c-mu`,
  `af-5664-pca9546-4-channel-stemma`, `af-5691-esp32-s3-reverse-tft-fea`, `af-5708-can-pal-breakout`,
  `af-5723-feather-rp2040-usb-host`, `af-5724-rp2040-can-bus-feather`, `af-5740-ano-rotary-encoder-to-i2`,
  `af-5743-mini-i2c-stemma-qt-gamep`, `af-5766-neodriver-stemma-qt`, `af-5768-rp2040-prop-maker-feathe`,
  `af-5769-audio-bff`, `af-5800-qualia-s3-rgb666`, `af-5807-husb238-usb-c-pd-breakou`,
  `af-5810-vcnl4020-proximity-and-l`, `af-5832-ina228-i2c-power-monitor`, `af-5877-can-bus-bff`,
  `af-5889-itsybitsy-esp32`, `af-5913-stemma-reflective-photo`, `af-5939-ir-receiver`,
  `af-5939-tsmp96000-code-learning`, `af-5964-sen54-or-sen55-adapter-b`, `af-5980-feather-rp2040-adalogger`,
  `af-5988-rs-232-full-pinout-level`, `af-5993-usb-type-c-vertical-brea`, `af-5997-ch334f-mini-4-port-usb-h`,
  `af-5999-ch334f-mini-2-port-usb-h`, `af-6000-feather-rp2350`, `af-6049-i2s-mic`,
  `af-6062-ina3221-triple-0-26-vdc`, `af-6064-vcnl4200-long-distance-i`, `af-6066-pixel-shifter`,
  `af-6067-lps28-pressure-sensor`, `af-6091-bq25185-usb-dc-solar-lit`, `af-6092-bq25185-with-3-3v-output`,
  `af-6106-bq25185-with-5v-boost-br`, `af-6109-a4988-stepper-motor-driv`, `af-6121-tmc2209-stepper-motor-dr`,
  `af-6178-1-28-240x240-round-displ`, `af-6223-dac7578-breakout`, `af-6250-pcm510x-i2s-dac`,
  `af-6280-tps65131-split-power-sup`, `af-6309-tlv320dac3100-i2s-dac`, `af-6318-i2c-to-8-channel-solenoi`,
  `af-6331-sen6x-breakout`, `af-6332-sparkle-motion-stick`, `af-6335-opt4048-xyz-color-sensor`,
  `af-6340-ina237-85v-10a-16-bit-dc`, `af-6348-wiz5500-ethernet-co-proc`, `af-6353-stspin220-stepper-motor`,
  `af-6354-tps61169-constant-curren`, `af-6357-as5600-magnetic-angle-se`, `af-6366-2-13in-eink-breakout-rev`,
  `af-6388-qmc5883p-triple-axis-mag`, `af-6403-mlx90632-fir-remote-temp`, `af-6413-bmp585-temperature-and-p`,
  `af-6426-sths34pf80-ir-presence-m`, `af-6431-ens161-mox-gas-sensor`, `af-6494-ads7128-8-channel-adc-an`,
  `af-711-dc-toy-motor`, `af-815-16-channel-12-bit-pwm-se`, `af-858-stepper-5v`,
  `af-870-mini-8x8-led-matrix-back`, `af-904-ina219-stemma-qt`, `af-938-oled-128x64`,
  `af-987-max98306-stereo-3-7w-cla`;
- Source: https://github.com/adafruit/Adafruit_CAD_Parts (local mirror + `main` at tree `0be074c1c4855bdb660f1d18809d5897756d6f3c`)
- Copyright: Adafruit Industries
- Licence: MIT License: https://opensource.org/license/mit
  (see `../THIRD-PARTY-LICENSES.txt`)
- Parts: 202 proven multi-solid, multi-colour `af-*` boards, displays, sensors, amplifiers, motor drivers, power modules, `af-562-pot-10k`, `af-5939-ir-receiver`, `af-5426-qtpy-esp32-s3`, `af-1143-micro-servo`, `af-711-dc-toy-motor`, and `af-858-stepper-5v`; each entry's exact STEP path is recorded in `source` inside `public/lib/index.json`.
- Pin provenance: fitted to plated through-holes or castellated edges within 0.35 mm against Tackjoint's official footprint pins and Adafruit's Eagle `.brd`/`.sch` files, and solder-tab through-holes for 711.
- Changes made: tessellated to `.bin` meshes with face colours (buried copper trace foils dropped and color-preserving vertex clustering applied when needed to stay <= 16,000 triangles), re-centred on pin centroid (or shaft/body center for motors) with bottom at `z = 0`, `wire_side` stored where applicable, and verified for through-hole barrels or solder-tab holes at every pin.

## 4. marbastlib (`mb-rotary-ec11e`)
- Source: https://github.com/ebastler/marbastlib (`main` at commit `6b0a9a73f579e377816d60b58eac2b3252de7868`)
  - Model: `3dmodels/ROT_EC11E.step`
  - Footprint: `footprints/marbastlib-various.pretty/ROT_Alps_EC11E-Switch.kicad_mod`
- Copyright: ebastler
- Licence: CERN Open Hardware Licence Version 2 - Permissive (`CERN-OHL-P 2.0`): https://ohwr.org/cern_ohl_p_v2.txt
  (see `../THIRD-PARTY-LICENSES.txt`)
- Changes made: tessellated to `.bin`, re-centred on measured leg tips, legs proven against the official Alps EC11E
  footprint (`A`, `B`, `C`, `S1`, `S2`).

## 5. SparkFun KiCad Libraries (`sf-sw-slide-spdt`, `sf-arduino-pro-mini`)
- Source: https://github.com/sparkfun/SparkFun-KiCad-Libraries (`main` at commit `07c18b5615d41bbc062f542906ab9c5d959cd9ce`)
  - Models: `3dmodels/Switch.3dshapes/Slide_SPDT_PTH_11.6x4.0mm.step`, `3dmodels/Board.3dshapes/SparkFun Arduino Pro Mini.step`
  - Footprint / pinout: `footprints/SparkFun-Switch.pretty/Slide_SPDT_PTH_11.6x4.0mm.kicad_mod`, Tackjoint `pw-sparkfun-pro-mini` (24 holes, `gap_max = 0.000 mm`)
- Copyright: SparkFun Electronics
- Licence: Creative Commons Attribution 4.0 International (`CC BY 4.0`): https://creativecommons.org/licenses/by/4.0/legalcode
  (see `../THIRD-PARTY-LICENSES.txt`)
- Changes made: tessellated to `.bin` with face colours, re-centred on measured leg tips / hole centroid, pins proven against the real solids.

## 6. Arduino Official Hardware Documentation (`arduino-nano-r4`, `arduino-uno-r4-wifi`)
- Source: https://github.com/arduino/docs-content (`main`)
  - Models: `content/hardware/nano/boards/nano-r4/downloads/ABX00142-step.zip`, `content/hardware/uno/boards/uno-r4-wifi/downloads/ABX00087-step.zip`
- Copyright: Arduino SA
- Licence: Creative Commons Attribution-ShareAlike 4.0 International (`CC BY-SA 4.0`): https://creativecommons.org/licenses/by-sa/4.0/legalcode
  (see `../THIRD-PARTY-LICENSES.txt`)
- Changes made: extracted official STEP files, tessellated to `.bin` with face colours (buried copper foils dropped, color-preserving simplification <= 16,000 tris), pins proven against official Arduino Nano R4 (30 plated holes) and Uno R4 WiFi (32 header tails) pinouts.

## 7. Tinkerforge KiCad Libraries (`tf-hc-sr04`)
- Source: https://github.com/Tinkerforge/kicad-libraries (`master`)
  - Model: `3d/Sensors_Detectors/HC-SR04.step`
- Copyright: Tinkerforge GmbH
- Licence: CERN Open Hardware Licence v1.1 (`CERN OHL 1.1`): https://ohwr.org/cern_ohl_v_1_1.txt
  (see `../THIRD-PARTY-LICENSES.txt`)
- Changes made: tessellated to `.bin` with 14 face colours, re-centred on measured 4-pin header tips (`VCC`, `TRIG`, `ECHO`, `GND`).

## 8. FreeCAD-library (`fc-toggle-spdt`, `fc-esp32-devkit-v1`)
- Source: https://github.com/FreeCAD/FreeCAD-library (`master`)
  - Models: `Electronics Parts/Switch/Mini toggle switch 1P2T/Interuptor conmutador 1P2T PCB.step` (by altenife), `Computing/SingleBoardComputers/ESP32/ESP32_DOIT_DevKit_v1/ESP32_DOIT_DevKit_V1.step` (by Charles Fox)
- Copyright: FreeCAD-library contributors
- Licence: Creative Commons Attribution 3.0 Unported (`CC BY 3.0`): https://creativecommons.org/licenses/by/3.0/legalcode
  (see `../THIRD-PARTY-LICENSES.txt`)
- Changes made: tessellated to `.bin` with face colours, re-centred on measured THT leg tips, pins proven against SPDT toggle and DOIT ESP32 DevKit V1 30-pin datasheets.

## 6. Ohmigami's own models (`n20-gearmotor`, `pwm-speed-board-1803bk`, `led-filament-*`, `cell18650-*`, `holder-18650-open`)
- Source: STEP models made for this project (not shipped in the release), imported via `tools/import_parts.py`:
  - `n20-gearmotor`: `n20_gearmotor.step` (own model after Pololu LP/MP/HP drawing; 12 × 10 × 35.8 mm, 26 solids, 6 colours, rear solder tabs `tab_a` and `tab_b`, decorative gears).
  - `pwm-speed-board-1803bk`: `pwm_speed_board_1803bk.step` (rev 2, 32 × 32 mm PCB; built from KiCad packages3D CC BY-SA 4.0 parts, Alps Alpine RK0971111-5R1211 drawing, and a real board; 120 solids, 20 colours; screw terminals `Power-`, `Power+`, `Motor+`, `Motor-`).
  - `led-filament-{18-5,26,38,40,54,68}mm`: `led_filament_<length>mm.step` (own models after seller listings; 4 solids, 3 colours; `+X` tab with hole = anode `A`, `-X` tab = cathode `K`).
  - `cell18650-tabs`, `cell18650-tabs-blue`, `cell18650-tabs-red`, `cell18650-bare`: `cell18650_*.step` (18.3 × 65.0 mm body, 81.0 mm over tabs, 1.4 mm holes at ±37.5 mm, axis 9.15 mm above wood, 43.8–46.0 g from Samsung SDI INR18650-25R and Molicel INR-18650-P28A datasheets; `cell18650-bare` has no holes and is for holders only).
  - `cell18650-protected-tabs`: `cell18650_protected_tabs.step` (black wrap, ~69.0 mm body / 85.0 mm over tabs, holes at ±39.5 mm, side ridge on `+Y`, ~47–50 g — length, ridge, and mass are typical values).
  - `holder-18650-open`: `holder_18650_open.step` (generic black open single-cell 18650 holder, 74.0 / 83.0 mm, lugs at +38.5 / -40.5 mm, cell axis 11.2 mm above wood, ~10–14 g typical; generic shape, check your own holder).
- Licence: own project models (GPL-3.0-or-later with the rest of Ohmigami); `pwm-speed-board-1803bk` incorporates KiCad packages3D sub-models under CC BY-SA 4.0 with the KiCad design exception.

Full third-party licence texts and notices are kept in `../THIRD-PARTY-LICENSES.txt`.
The models are provided without warranty of any kind.
