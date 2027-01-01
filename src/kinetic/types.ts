// Contracts for moving wire sculptures (Ferris wheel, Oil rig, Helicopter).
// Pure data and geometry: no DOM, no Three.js.
import type { V3 } from '../types.ts';
import type { WireColour } from '../wire-colour.ts';

export type KineticKind = 'ferris-wheel' | 'oil-rig' | 'helicopter' | 'servo-gate' | 'carousel' | 'flapping-bird' | 'radar' | 'rocket-pad';
export type KineticControlMode = 'speed-board' | '555-knob' | 'pico-knob' | 'switch';
export type KineticPowerSource = 'cell-18650' | 'usb-5v';
export type KineticLedColor = 'warm-white' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'white';

export type RimLedSpec = {
  id: string;
  color: KineticLedColor;
  spokeIndex: number;
};

export type FerrisWheelKineticSpec = {
  kind: 'ferris-wheel';
  motorPartId: string;
  motorHeaderPartId?: string;         // optional 2-pin base header feeding sleeved soft wires up the right tower to the hub motor
  wheelDiameterMm: number;            // 60..160 mm
  spokeCount: number;                 // 6..16 spokes per side
  gondolaCount: number;               // 0..12 hanging seats
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  switchPartId?: string;
  speedKnobPartId?: string;
  plusTowerAnchorPartId: string;      // PTC polyfuse or resistor anchoring the + slip tower
  plusNetName: string;                // fused plus net feeding the left slip bearing
  groundNetName: string;              // ground net on the right slip bearing
  rimLeds: RimLedSpec[];              // optional spoke star LEDs (empty when seats carry LEDs)
  seatLedColor?: KineticLedColor;     // colour of per-seat COB light sticks (default 'warm-white')
  seatFilamentLengthMm?: 18.5 | 26 | 38 | 40; // offered 3 V COB light-stick length that fits the wheel (default 18.5 mm)
  seatResistorOhms?: number;          // per-length series resistor from led_filament.json (330/220/150 ohm)
  seatLedPartType?: string;           // real public/lib led-filament-* part id
  seatResistorPartType?: string;      // real public/lib part id for per-seat floor resistor
  wheelCenterXY?: [number, number];   // optional explicit XY center of wheel axle
};

export type OilRigKineticSpec = {
  kind: 'oil-rig';
  motorPartId: string;
  towerHeightMm: number;              // 65..130 mm
  strokeLengthMm: number;             // 14..32 mm vertical polished-rod stroke
  strokesPerMinuteTarget: number;     // 6..12 strokes/min
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  switchPartId?: string;
  speedKnobPartId?: string;
  beaconLedPartId?: string;           // red warning beacon at derrick crown
  towerLedPartIds?: string[];         // LEDs mounted along the derrick levels
  groundNetName: string;
};

export type HelicopterKineticSpec = {
  kind: 'helicopter';
  motorPartId: string;
  rotorRadiusMm: number;              // 48..80 mm main rotor radius
  bladeCount: number;                 // 2..4 round-ended wire blades
  bodyScale: number;                  // 0.80..1.25 fuselage/boom scale
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  switchPartId?: string;
  speedKnobPartId?: string;
  cockpitLedPartIds?: string[];
  tailLedPartId?: string;
  landingLedPartIds?: string[];
  groundNetName: string;
  /** Optional slip-ring + feeder rail powering real COB LED filament sticks along every rotor blade. */
  rotorPlusNetName?: string;
  rotorPtcPartId?: string;
  bladeFilamentLengthMm?: 18.5 | 26 | 38;
  bladeLedPartType?: string;
  bladeResistorOhms?: number;
  bladeLedColor?: KineticLedColor;
};

export type ServoGateKineticSpec = {
  kind: 'servo-gate';
  controlMode?: KineticControlMode;
  speedKnobPartId?: string;
  motorPartId: string;                // af-1143-micro-servo part id
  servoHeaderPartId: string;          // 3-pin 2.54 mm header feeding flexible servo cable
  hingeFeedPartId: string;            // 2-pin post feeding flexible pigtail onto moving gate arm
  contactPostPartId: string;          // 2-pin post anchoring the stationary brass contact arch
  armLengthMm: number;                // 32..56 mm brass gate arm length from servo horn shaft
  openAngleDeg: number;               // e.g. 36 deg (arm up, >= 3 mm clear of contact)
  closedAngleDeg: number;             // e.g. 0 deg (arm down, touches contact with slight spring wipe)
  closedAngleRangeDeg: [number, number]; // exact geometric angle window [lo, hi] where contact is closed
  gateInNetName: string;              // current-limited net on moving gate arm
  gateOutNetName: string;             // switched net feeding the LED row from stationary contact
  groundNetName: string;
  switchedLedPartIds: string[];
};

export type CarouselKineticSpec = {
  kind: 'carousel';
  motorPartId: string;
  canopyDiameterMm: number;           // 70..140 mm conical brass canopy diameter
  ribCount: number;                   // 6..12 canopy ribs
  seatCount: number;                  // 3..8 hanging carousel seats/mounts
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  switchPartId?: string;
  speedKnobPartId?: string;
  groundNetName: string;
  canopyCenterXY?: [number, number];
};

export type FlappingBirdKineticSpec = {
  kind: 'flapping-bird';
  motorPartId: string;
  wingspanMm: number;                 // 90..160 mm total wingspan
  flapsPerMinuteTarget: number;       // 16..28 graceful slow wingbeats/minute
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  switchPartId?: string;
  speedKnobPartId?: string;
  groundNetName: string;
};

export type RadarDriveMode = 'geared' | 'servo';

export type RadarKineticSpec = {
  kind: 'radar';
  driveMode: RadarDriveMode;
  motorPartId: string;
  servoHeaderPartId?: string;
  dishDiameterMm: number;             // 64..112 mm parabolic lattice dish diameter
  towerHeightMm: number;              // 48..84 mm turning mount height
  sweepHalfAngleDeg: number;          // e.g. 60 deg for servo part-turn sweep (-60..+60 deg)
  controlMode: KineticControlMode;
  powerSource?: KineticPowerSource;
  switchPartId?: string;
  speedKnobPartId?: string;
  sweepLedPartId: string;
  statusLedPartIds: string[];
  groundNetName: string;
  dishCenterXY?: [number, number];
};

export type RocketPadKineticSpec = {
  kind: 'rocket-pad';
  controlMode?: KineticControlMode;
  powerSource?: KineticPowerSource;
  speedKnobPartId?: string;
  motorPartId: string;                // af-1143-micro-servo part id
  servoHeaderPartId: string;          // 3-pin 2.54 mm header feeding flexible servo cable
  startButtonPartId: string;          // kc-sw-push-6mm start button
  rocketHeightMm: number;             // 90..150 mm tapered wire rocket height
  towerHeightMm: number;              // 104..168 mm lattice service tower height
  swingAngleDeg: number;              // 40..70 deg servo retraction swing angle
  countdownLedPartIds: string[];      // T-3 red, T-2 yellow, T-1 green
  engineLedPartIds: string[];         // warm engine LEDs under the nozzle
  groundNetName: string;
  rocketCenterXY?: [number, number];
  towerCenterXY?: [number, number];
};

export type KineticSpec =
  | FerrisWheelKineticSpec
  | OilRigKineticSpec
  | HelicopterKineticSpec
  | ServoGateKineticSpec
  | CarouselKineticSpec
  | FlappingBirdKineticSpec
  | RadarKineticSpec
  | RocketPadKineticSpec;

/** One rubber-band drive stage: small sleeve on driver shaft to grooved wire wheel on driven shaft. */
export type DriveStageSpec = {
  stageNumber: 1 | 2;
  driverSleeveDiameterMm: number;
  drivenWheelDiameterMm: number;
  centerDistanceMm: number;
  stageRatio: number;
  stageEfficiency: number;
  beltPathLengthMm: number;
  bandSize: string;                    // common US stationery rubber band size (e.g. '#12', '#14', '#16')
  bandFlatLengthMm: number;
  bandStretchPercent: number;
  wrapAngleDeg: number;
  driverSlipTorqueMNm: number;         // Euler-Eytelwein slip torque at driver sleeve
  drivenSlipTorqueMNm: number;         // equivalent slip torque at driven wheel
};

/** Honest datasheet and drive-reduction numbers for N20 micro metal gearmotor (Pololu LP 6V), bare 130 motor, or micro servo (#1143). */
export type DriveSpecification = {
  motorPartType: 'n20-gearmotor' | 'af-711-dc-toy-motor' | 'af-1143-micro-servo';
  motorDatasheetSource: string;
  pololuItemNumber?: string;           // e.g. '#1095' (250:1 LP 6V), '#1097' (150:1), '#4790' (380:1), '#1596' (1000:1)
  gearRatioName?: string;              // standard Pololu ratio label (e.g. '250:1', '380:1', '1000:1')
  gearboxLengthMm?: number;            // 9.0 mm for 5:1..380:1, 12.5 mm for 1000:1
  gearboxTorqueLimitMNm?: number;      // Pololu recommended instantaneous gearbox torque limit (196.1 or 245.2 mN*m)
  stalledOutputTorqueMNm?: number;     // output torque at limited stall current when a finger stops the piece
  separateLoadBearing?: boolean;       // true when a separate brass bearing carries weight and side push
  shaftSideLoadNote?: string;          // side-load handling summary
  supplyVoltageV: number;
  powerSource?: KineticPowerSource;
  supplyMinVoltageV?: number;          // e.g. 3.0 V for 18650 cell, 4.75 V for USB-C
  supplyMaxVoltageV?: number;          // e.g. 4.2 V for 18650 cell, 5.25 V for USB-C
  estimatedRpmAt3V?: number;           // scaled from Pololu 6 V datasheet figure (estimate)
  estimatedRpmAt4_2V?: number;         // scaled from Pololu 6 V datasheet figure (estimate)
  estimatedRuntimeHours2500mAh?: number; // estimated run time from a 2500 mAh 18650 cell (85% usable capacity)
  cellVoltageNote?: string;            // honest plain note on 3.0-4.2 V speed, 3 V light-stick dimming, Pico VSYS, or servo 4.8 V limit
  ballastResistanceOhms: number;
  ballastRatedWatts: number;
  ballastStallWatts: number;
  motorStallWatts?: number;
  runningCurrentAmps: number;
  stallCurrentAmps: number;
  supplyMaxCurrentAmps: number;
  driverMaxCurrentAmps: number;
  motorTerminalVoltageV: number;
  minStartVoltageV: number;
  minPwmDuty: number;                  // lowest PWM duty cycle where motor starts from rest (without kick-start)
  picoKickStartMs?: number;            // Pico kick-start pulse duration (ms) at 90% duty
  motorShaftRpm: number;
  driveMechanism: 'direct-gearbox' | 'rubber-band' | 'servo-horn';
  driveRollerDiameterMm: number;       // 3.0 mm D-shaft (direct-gearbox) or Stage 1 sleeve diameter
  drivenPulleyDiameterMm: number;      // coupling/hub diameter (direct-gearbox) or driven wheel diameter
  stages?: DriveStageSpec[];           // omitted for direct-gearbox; 1 or 2 stages for band drive
  reductionRatio: number;              // exact gearbox ratio (direct-gearbox) or total stage ratio
  transmissionEfficiency: number;
  countershaftFrictionOutputMNm?: number; // 0 for direct-gearbox
  outputBandSlipTorqueMNm?: number;    // omitted for direct-gearbox
  outputRpm: number;                   // wheel RPM, pumpjack strokes/min, flaps/min, or main rotor RPM at full duty
  outputRpmMinWithKnob: number;        // speed at lowest starting PWM duty
  centrifugalSwingDeg?: number;        // outward swing angle atan(w^2 R / g) for hanging parts at full speed
  availableOutputTorqueMNm: number;
  requiredPeakTorqueMNm: number;
  torqueReserveRatio: number;          // availableOutputTorqueMNm / requiredPeakTorqueMNm (must be >= 3)
};

export type KineticWireMaterial = 'brass' | 'gnd' | 'pwr' | 'belt' | 'soft';

export type KineticWireGroup = {
  id: string;
  label: string;
  netName: string | null;             // electrical net carried by this metal, or null if insulated/belt
  wireDiameterMm: number;
  material: KineticWireMaterial;
  paths: V3[][];
  joints: V3[];
  connectSegments?: [V3, V3][];       // segments where the router may land taps for the same net
};

export type MountedMovingLed = {
  id: string;
  color: KineticLedColor;
  position: V3;
  axisDirection: V3;                  // direction from cathode (-) to anode (+)
  plusContactPoint: V3;
  groundContactPoint: V3;
  partType?: string;                  // public/lib mesh id (defaults to 'led')
  label?: string;                     // honest true part name
  rotationDeg?: V3;                   // base Euler XYZ rotation in degrees
  swingRad?: number;                  // pendulum swing angle around world Y (rad)
  pinNets?: Record<string, string>;   // explicit net name per pin/tab (or 'unused')
  unusedPins?: string[];              // pins explicitly left unused
};

export type MountedMovingPart = {
  id: string;
  partType: string;
  label: string;
  position: V3;
  rotationDeg: V3;
  swingRad?: number;
  pinNets?: Record<string, string>;   // explicit net name per leg/pad (or 'unused')
  unusedPins?: string[];              // pins explicitly left unused
};

export type MovingWireBody = {
  id: string;
  label: string;
  motionKind: 'spin' | 'pendulum' | 'linkage';
  axisOrigin: V3;
  axisDirection: V3;
  netName: string | null;
  wireDiameterMm: number;
  material: KineticWireMaterial;
  paths: V3[][];
  joints: V3[];
  mountedLeds?: MountedMovingLed[];
  mountedParts?: MountedMovingPart[];
};

export type BearingSpec = {
  id: string;
  label: string;
  center: V3;
  axis: V3;
  shaftRadiusMm: number;
  innerRadiusMm: number;              // inner radius of brass tube / eyelet (> shaftRadiusMm for radial play)
  lengthMm: number;
  radialPlayMm: number;
  isSlipContact: boolean;
  netName: string | null;
};

export type IntentionalContact = {
  id: string;
  kind: 'bearing' | 'slip-contact' | 'drive-belt' | 'rod-guide' | 'shaft-coupling';
  description: string;
  point: V3;
  zoneRadiusMm: number;
  bodyIds: [string, string];
  netName: string | null;             // shared net if conductive; null if non-conductive belt/insulated guide
};

export type SoftWireRun = {
  id: string;
  netName: string | null;
  description: string;
  diameterMm: number;
  paths: V3[][];
  colours?: WireColour[];             // one per path; copper when left out
};

export type SweptKeepoutBox = [number, number, number, number, number, number]; // x0, x1, y0, y1, z0, z1

export type KineticPose = {
  primaryAngleRad: number;            // wheel angle, crank angle, or main rotor angle
  gondolaSwingRad: number;            // dynamic pendulum swing offset of gondolas
  movingBodies: MovingWireBody[];
  circuitClosed: boolean;             // true when slip contacts & switch/PWM close the LED/motor path
  poseContacts?: IntentionalContact[]; // moving slip-contact zones evaluated at this pose
};

export type NamedFreeEnd = {
  bodyId: string;
  label: string;
  point: V3;
};

export type BuiltKinetic = {
  kind: KineticKind;
  title: string;
  summary: string;
  safetyNotes: string[];
  drive: DriveSpecification;
  stationaryStructures: KineticWireGroup[];
  bearings: BearingSpec[];
  intentionalContacts: IntentionalContact[];
  softWires: SoftWireRun[];
  sweptBoxes: SweptKeepoutBox[];
  restPose: KineticPose;
  /** Decorative or kinematic wire tips intentionally left open in this sculpture (named by the piece itself). */
  namedFreeEnds?: NamedFreeEnd[];
};
