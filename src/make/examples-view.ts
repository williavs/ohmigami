// Secondary views opened from the picker's two quiet links:
// "Start from an example" (ready circuit blocks) and "Things that move" (all 6 kinetic sculptures).
// Both open with a clear Back button returning straight to the parts grid.
import type {
  GenerateOk,
  LedColour,
  OptionCatalog,
  SpeedPreset,
  SupplyId,
  Wish,
} from '../generate/index.ts';
import { microPythonFor } from '../generate/programs/index.ts';
import {
  ferrisFilamentOptionsFor,
  makeCarouselSpec,
  makeFerrisWheelSpec,
  makeFlappingBirdSpec,
  makeHelicopterSpec,
  makeOilRigSpec,
  makeRadarSpec,
  makeRocketPadSpec,
  makeServoGateSpec,
  ROCKET_DOES_NOT_FLY_NOTE,
  type KineticControlMode,
  type KineticKind,
  type KineticLedColor,
  type RadarDriveMode,
} from '../kinetic/index.ts';
import type { Parts, Spec } from '../types.ts';
import {
  COLOUR_LABELS,
  SPEED_LABELS,
  defaultDraftFor,
  resizeBlockColours,
  validateMakeState,
  type MakeBlockDraft,
  type MakeState,
  type MakeValidation,
} from './state.ts';

export type KineticChoiceState = {
  kind: KineticKind;
  controlMode: KineticControlMode;
  wheelDiameterMm: number;
  spokeCount: number;
  gondolaCount: number;
  seatLedColor: KineticLedColor;
  seatFilamentLengthMm: 18.5 | 26 | 38 | 40;
  towerHeightMm: number;
  strokeLengthMm: number;
  strokesPerMinuteTarget: number;
  rotorRadiusMm: number;
  bladeCount: 2 | 3 | 4;
  bodyScale: number;
  armLengthMm: number;
  gateLedCount: number;
  canopyDiameterMm: number;
  ribCount: number;
  seatCount: number;
  wingspanMm: number;
  flapsPerMinuteTarget: number;
  radarDishDiameterMm: number;
  radarTowerHeightMm: number;
  radarDriveMode: RadarDriveMode;
  rocketHeightMm: number;
  rocketTowerHeightMm: number;
  rocketSwingAngleDeg: number;
};

export function initialKineticChoice(): KineticChoiceState {
  return {
    kind: 'ferris-wheel',
    controlMode: 'speed-board',
    wheelDiameterMm: 120,
    spokeCount: 8,
    gondolaCount: 8,
    seatLedColor: 'warm-white',
    seatFilamentLengthMm: 18.5,
    towerHeightMm: 88,
    strokeLengthMm: 22,
    strokesPerMinuteTarget: 24,
    rotorRadiusMm: 64,
    bladeCount: 4,
    bodyScale: 1.0,
    armLengthMm: 42,
    gateLedCount: 2,
    canopyDiameterMm: 112,
    ribCount: 6,
    seatCount: 6,
    wingspanMm: 128,
    flapsPerMinuteTarget: 42,
    radarDishDiameterMm: 88,
    radarTowerHeightMm: 66,
    radarDriveMode: 'geared',
    rocketHeightMm: 120,
    rocketTowerHeightMm: 136,
    rocketSwingAngleDeg: 55,
  };
}

export function buildChosenKineticSpec(c: KineticChoiceState): Spec {
  if (c.kind === 'ferris-wheel') {
    return makeFerrisWheelSpec({
      wheelDiameterMm: c.wheelDiameterMm,
      spokeCount: c.spokeCount,
      gondolaCount: c.gondolaCount,
      seatLedColor: c.seatLedColor,
      seatFilamentLengthMm: c.seatFilamentLengthMm,
      controlMode: c.controlMode,
    });
  }
  if (c.kind === 'oil-rig') {
    return makeOilRigSpec({
      towerHeightMm: c.towerHeightMm,
      strokeLengthMm: c.strokeLengthMm,
      strokesPerMinuteTarget: c.strokesPerMinuteTarget,
      controlMode: c.controlMode,
    });
  }
  if (c.kind === 'servo-gate') {
    return makeServoGateSpec({
      armLengthMm: c.armLengthMm,
      ledCount: c.gateLedCount,
    });
  }
  if (c.kind === 'carousel') {
    return makeCarouselSpec({
      canopyDiameterMm: c.canopyDiameterMm,
      ribCount: c.ribCount,
      seatCount: c.seatCount,
      controlMode: c.controlMode,
    });
  }
  if (c.kind === 'flapping-bird') {
    return makeFlappingBirdSpec({
      wingspanMm: c.wingspanMm,
      flapsPerMinuteTarget: c.flapsPerMinuteTarget,
      controlMode: c.controlMode,
    });
  }
  if (c.kind === 'radar') {
    return makeRadarSpec({
      dishDiameterMm: c.radarDishDiameterMm,
      towerHeightMm: c.radarTowerHeightMm,
      driveMode: c.radarDriveMode,
      controlMode: c.controlMode,
    });
  }
  if (c.kind === 'rocket-pad') {
    return makeRocketPadSpec({
      rocketHeightMm: c.rocketHeightMm,
      towerHeightMm: c.rocketTowerHeightMm,
      swingAngleDeg: c.rocketSwingAngleDeg,
    });
  }
  return makeHelicopterSpec({
    rotorRadiusMm: c.rotorRadiusMm,
    bladeCount: c.bladeCount,
    bodyScale: c.bodyScale,
    controlMode: c.controlMode,
  });
}

function makeBackBar(title: string, onBack: () => void): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'subview-bar';
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'subview-back';
  backBtn.dataset.makeTab = 'pick';
  backBtn.textContent = 'Back to parts';
  backBtn.onclick = onBack;
  const heading = document.createElement('h3');
  heading.className = 'make-heading';
  heading.textContent = title;
  bar.append(backBtn, heading);
  return bar;
}

function makeErrorBox(text: string, id: string): HTMLElement {
  const box = document.createElement('p');
  box.id = id;
  box.className = 'make-error';
  box.setAttribute('role', 'alert');
  box.textContent = text;
  return box;
}

function downloadPython(filename: string, code: string) {
  const blob = new Blob([code], { type: 'text/x-python' });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderMovingView(options: {
  choice: KineticChoiceState;
  busy: boolean;
  onChange: (next: KineticChoiceState) => void;
  onBack: () => void;
  onMakeKinetic?: (spec: Spec, slug: string) => void;
}): HTMLElement {
  const { choice: c, busy, onChange, onBack, onMakeKinetic } = options;
  const section = document.createElement('section');
  section.className = 'make-section';
  section.dataset.group = 'things-that-move';
  section.append(makeBackBar('Things that move', onBack));

  const card = document.createElement('div');
  card.className = 'make-kinetic-card';

  const tabs = document.createElement('div');
  tabs.className = 'make-kinetic-tabs';
  const kinds: [KineticKind, string][] = [
    ['ferris-wheel', 'Ferris wheel'],
    ['oil-rig', 'Oil rig'],
    ['helicopter', 'Helicopter'],
    ['servo-gate', 'Servo gate'],
    ['carousel', 'Carousel'],
    ['flapping-bird', 'Flapping bird'],
    ['radar', 'Radar dish'],
    ['rocket-pad', 'Rocket launch pad'],
  ];
  for (const [kindId, label] of kinds) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `make-kinetic-tab${c.kind === kindId ? ' active' : ''}`;
    btn.dataset.kineticKind = kindId;
    btn.textContent = label;
    btn.disabled = busy;
    btn.onclick = () => onChange({ ...c, kind: kindId });
    tabs.append(btn);
  }
  card.append(tabs);

  const addSelect = <T extends string | number>(
    labelText: string,
    role: string,
    opts: [T, string][],
    current: T,
    onPick: (val: T) => void,
  ) => {
    const field = document.createElement('label');
    field.className = 'make-field';
    field.textContent = labelText;
    const select = document.createElement('select');
    select.dataset.role = role;
    select.disabled = busy;
    for (const [val, text] of opts) select.append(new Option(text, String(val)));
    select.value = String(current);
    select.onchange = () => {
      const parsed = (typeof current === 'number' ? Number(select.value) : select.value) as T;
      onPick(parsed);
    };
    field.append(select);
    card.append(field);
  };

  if (c.kind === 'ferris-wheel') {
    addSelect('Wheel size', 'kinetic-wheel-dia', [[80, '80 mm'], [100, '100 mm'], [120, '120 mm'], [140, '140 mm'], [160, '160 mm']], c.wheelDiameterMm, v => onChange({ ...c, wheelDiameterMm: v }));
    addSelect('Spokes', 'kinetic-spokes', [[6, '6 spokes'], [8, '8 spokes'], [10, '10 spokes'], [12, '12 spokes'], [16, '16 spokes']], c.spokeCount, v => onChange({ ...c, spokeCount: v }));
    addSelect('Seats', 'kinetic-gondolas', [[0, 'No seats'], [4, '4 seats'], [6, '6 seats'], [8, '8 seats'], [10, '10 seats'], [12, '12 seats']], c.gondolaCount, v => onChange({ ...c, gondolaCount: v }));
    addSelect(
      'Seat lights',
      'kinetic-seat-led-color',
      [
        ['warm-white', 'Warm white'],
        ['white', 'Cool white'],
        ['yellow', 'Yellow'],
        ['orange', 'Orange'],
        ['red', 'Red'],
        ['green', 'Green'],
        ['blue', 'Blue'],
      ],
      c.seatLedColor,
      v => onChange({ ...c, seatLedColor: v }),
    );
    if (c.gondolaCount > 0) {
      const { fitting, excludedReasons } = ferrisFilamentOptionsFor(c.wheelDiameterMm);
      const activeLength = fitting.some(f => f.lengthMm === c.seatFilamentLengthMm)
        ? c.seatFilamentLengthMm
        : ((fitting[0]?.lengthMm ?? 18.5) as 18.5 | 26 | 38 | 40);
      addSelect(
        'Light stick length',
        'kinetic-seat-filament-length',
        fitting.map(f => [f.lengthMm as 18.5 | 26 | 38 | 40, `${f.lengthMm} mm (${f.recommendedResistor5VOhms} ohm, ${f.maxCurrentMa} mA max)`]),
        activeLength,
        v => onChange({ ...c, seatFilamentLengthMm: v }),
      );
      if (excludedReasons.length > 0) {
        const note = document.createElement('p');
        note.className = 'make-note';
        note.textContent = excludedReasons.join(' ');
        card.append(note);
      }
    }
  } else if (c.kind === 'oil-rig') {
    addSelect('Tower height', 'kinetic-tower-h', [[70, '70 mm'], [88, '88 mm'], [108, '108 mm'], [124, '124 mm']], c.towerHeightMm, v => onChange({ ...c, towerHeightMm: v }));
    addSelect('Pump stroke', 'kinetic-stroke', [[16, '16 mm'], [22, '22 mm'], [28, '28 mm']], c.strokeLengthMm, v => onChange({ ...c, strokeLengthMm: v }));
    addSelect('Speed', 'kinetic-spm', [[21, '21 strokes/min'], [24, '24 strokes/min'], [28, '28 strokes/min']], c.strokesPerMinuteTarget, v => onChange({ ...c, strokesPerMinuteTarget: v }));
  } else if (c.kind === 'helicopter') {
    addSelect('Rotor diameter', 'kinetic-rotor', [[52, '104 mm'], [64, '128 mm'], [76, '152 mm']], c.rotorRadiusMm, v => onChange({ ...c, rotorRadiusMm: v }));
    addSelect('Blades', 'kinetic-blades', [[2, '2 blades'], [3, '3 blades'], [4, '4 blades']], c.bladeCount, v => onChange({ ...c, bladeCount: v as 2 | 3 | 4 }));
    addSelect('Body size', 'kinetic-scale', [[0.9, 'Compact (0.9x)'], [1.0, 'Standard (1.0x)'], [1.15, 'Large (1.15x)']], c.bodyScale, v => onChange({ ...c, bodyScale: v }));
  } else if (c.kind === 'carousel') {
    addSelect('Canopy size', 'kinetic-canopy-dia', [[100, '100 mm'], [112, '112 mm'], [120, '120 mm']], c.canopyDiameterMm, v => onChange({ ...c, canopyDiameterMm: v }));
    addSelect('Canopy ribs', 'kinetic-ribs', [[6, '6 ribs'], [8, '8 ribs'], [10, '10 ribs'], [12, '12 ribs']], c.ribCount, v => onChange({ ...c, ribCount: v }));
    addSelect('Horses', 'kinetic-seats', [[4, '4 horses'], [6, '6 horses'], [8, '8 horses']], c.seatCount, v => onChange({ ...c, seatCount: v }));
  } else if (c.kind === 'flapping-bird') {
    addSelect('Wingspan', 'kinetic-wingspan', [[96, '96 mm'], [128, '128 mm'], [154, '154 mm']], c.wingspanMm, v => onChange({ ...c, wingspanMm: v }));
    addSelect('Wingbeats', 'kinetic-fpm', [[38, '38 flaps/min'], [42, '42 flaps/min'], [48, '48 flaps/min']], c.flapsPerMinuteTarget, v => onChange({ ...c, flapsPerMinuteTarget: v }));
  } else if (c.kind === 'radar') {
    addSelect('Dish size', 'kinetic-radar-dish', [[72, '72 mm'], [88, '88 mm'], [104, '104 mm']], c.radarDishDiameterMm, v => onChange({ ...c, radarDishDiameterMm: v }));
    addSelect('Mount height', 'kinetic-radar-tower', [[54, '54 mm'], [66, '66 mm'], [78, '78 mm']], c.radarTowerHeightMm, v => onChange({ ...c, radarTowerHeightMm: v }));
    addSelect('Turn drive', 'kinetic-radar-drive', [['geared', 'Full 360 deg (geared motor)'], ['servo', '120 deg sweep (micro servo)']], c.radarDriveMode, v => onChange({ ...c, radarDriveMode: v }));
  } else if (c.kind === 'rocket-pad') {
    addSelect('Rocket height', 'kinetic-rocket-h', [[96, '96 mm'], [120, '120 mm'], [144, '144 mm']], c.rocketHeightMm, v => onChange({ ...c, rocketHeightMm: v }));
    addSelect('Service tower', 'kinetic-rocket-tower', [[112, '112 mm'], [136, '136 mm'], [156, '156 mm']], c.rocketTowerHeightMm, v => onChange({ ...c, rocketTowerHeightMm: v }));
    addSelect('Arm swing', 'kinetic-rocket-swing', [[45, '45 deg'], [55, '55 deg'], [65, '65 deg']], c.rocketSwingAngleDeg, v => onChange({ ...c, rocketSwingAngleDeg: v }));
    const staticNote = document.createElement('p');
    staticNote.className = 'make-program-note';
    staticNote.textContent = ROCKET_DOES_NOT_FLY_NOTE;
    card.append(staticNote);
  } else {
    addSelect('Gate arm length', 'kinetic-arm-len', [[36, '36 mm'], [42, '42 mm'], [50, '50 mm']], c.armLengthMm, v => onChange({ ...c, armLengthMm: v }));
    addSelect('Switched LEDs', 'kinetic-gate-leds', [[1, '1 LED'], [2, '2 LEDs'], [3, '3 LEDs']], c.gateLedCount, v => onChange({ ...c, gateLedCount: v }));
  }

  if (c.kind !== 'servo-gate' && c.kind !== 'rocket-pad' && !(c.kind === 'radar' && c.radarDriveMode === 'servo')) {
    addSelect(
      'Motor control',
      'kinetic-control',
      [['speed-board', 'Speed board (1803BK)'], ['pico-knob', 'Pico + speed board'], ['switch', 'Slide switch']],
      c.controlMode,
      v => onChange({ ...c, controlMode: v }),
    );
  }

  const draftSpec = buildChosenKineticSpec(c);
  const prog = microPythonFor(draftSpec);
  if (prog) {
    const savePy = document.createElement('button');
    savePy.type = 'button';
    savePy.dataset.role = 'kinetic-save-py';
    savePy.textContent = `Save MicroPython (${prog.filename})`;
    savePy.onclick = () => downloadPython(prog.filename, prog.code);
    const note = document.createElement('p');
    note.className = 'make-program-note';
    note.textContent = prog.disclaimer;
    card.append(savePy, note);
  }

  const makeKineticBtn = document.createElement('button');
  makeKineticBtn.type = 'button';
  makeKineticBtn.id = 'make-kinetic-submit';
  makeKineticBtn.className = 'primary';
  makeKineticBtn.disabled = busy;
  const names: Record<KineticKind, string> = {
    'ferris-wheel': 'Ferris wheel',
    'oil-rig': 'Oil rig',
    helicopter: 'Helicopter',
    'servo-gate': 'Servo gate',
    carousel: 'Carousel',
    'flapping-bird': 'Flapping bird',
    radar: 'Radar dish',
    'rocket-pad': 'Rocket launch pad',
  };
  makeKineticBtn.textContent = `Make ${names[c.kind]}`;
  makeKineticBtn.onclick = () => onMakeKinetic?.(buildChosenKineticSpec(c), `made-${c.kind}`);
  card.append(makeKineticBtn);

  section.append(card);
  return section;
}

export function renderExamplesView(options: {
  state: MakeState;
  optionCatalog: OptionCatalog;
  parts: Parts;
  busy: boolean;
  busyMessage: string;
  nextKey: () => number;
  onUpdateState: (update: (current: MakeState) => MakeState) => void;
  getState: () => MakeState;
  onBack: () => void;
  onMake: (wish: Wish, generated: GenerateOk) => void;
  onEditInPicker: (spec: Spec) => void;
}): HTMLElement {
  const {
    state,
    optionCatalog,
    parts,
    busy,
    busyMessage,
    nextKey,
    onUpdateState,
    getState,
    onBack,
    onMake,
    onEditInPicker,
  } = options;
  const validation = validateMakeState(state, optionCatalog, parts);

  const wrap = document.createElement('div');
  wrap.className = 'make-section';
  wrap.append(makeBackBar('Start from an example', onBack));

  const updateDraft = (key: number, update: (draft: MakeBlockDraft) => MakeBlockDraft) => {
    onUpdateState(cur => ({
      ...cur,
      blocks: cur.blocks.map(draft => (draft.key === key ? update(draft) : draft)),
    }));
  };

  // Blocks section
  const addRow = document.createElement('div');
  addRow.className = 'make-add-grid';
  for (const option of optionCatalog.blocks) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'make-add-btn';
    button.dataset.addBlock = option.id;
    button.textContent = `Add ${option.name}`;
    button.title = option.description;
    button.disabled = busy;
    button.onclick = () => {
      onUpdateState(cur => ({
        ...cur,
        blocks: [...cur.blocks, defaultDraftFor(option, nextKey())],
      }));
    };
    addRow.append(button);
  }
  wrap.append(addRow);

  if (!validation.ok && validation.target.place === 'blocks') {
    wrap.append(makeErrorBox(validation.error, 'make-error-blocks'));
  }

  if (state.blocks.length > 0) {
    const list = document.createElement('div');
    list.className = 'make-block-list';
    state.blocks.forEach((draft, index) => {
      list.append(renderBlockCard(draft, index, state, optionCatalog, validation, busy, onUpdateState, updateDraft));
    });
    wrap.append(list);
  }

  // Supply section
  const supplySection = document.createElement('section');
  supplySection.className = 'make-section';
  const supplyLabel = document.createElement('label');
  supplyLabel.className = 'make-field';
  supplyLabel.textContent = 'Power supply';
  const supplySelect = document.createElement('select');
  supplySelect.id = 'make-supply';
  supplySelect.disabled = busy;
  for (const supply of optionCatalog.supplies) {
    supplySelect.append(new Option(supply.label, supply.id));
  }
  supplySelect.value = state.supply;
  supplySelect.onchange = () => onUpdateState(cur => ({ ...cur, supply: supplySelect.value as SupplyId }));
  supplyLabel.append(supplySelect);
  supplySection.append(supplyLabel);
  if (!validation.ok && validation.target.place === 'supply') {
    supplySection.append(makeErrorBox(validation.error, 'make-error-supply'));
  }
  wrap.append(supplySection);

  // Footer
  const footer = document.createElement('div');
  footer.className = 'make-footer';
  if (!validation.ok && validation.target.place === 'general') {
    footer.append(makeErrorBox(validation.error, 'make-error-general'));
  }
  if (validation.ok) {
    const summary = document.createElement('p');
    summary.className = 'make-summary';
    const partsCount = validation.result.spec.parts.length;
    const timingNote = validation.result.timing.length
      ? `, ${validation.result.timing.map(t => `${t.actualHz.toFixed(1)} Hz`).join(' / ')}`
      : '';
    summary.textContent = `${partsCount} parts${timingNote}. ${validation.result.power.supplyLimitNote}`;
    footer.append(summary);

    const toPicker = document.createElement('button');
    toPicker.type = 'button';
    toPicker.id = 'make-to-picker';
    toPicker.className = 'pick-suggest-btn';
    toPicker.textContent = 'Edit these parts as tiles';
    toPicker.disabled = busy;
    toPicker.onclick = () => onEditInPicker(validation.result.spec);
    footer.append(toPicker);

    if (validation.result.program) {
      const prog = validation.result.program;
      const savePy = document.createElement('button');
      savePy.type = 'button';
      savePy.id = 'make-save-py';
      savePy.textContent = `Save MicroPython (${prog.filename})`;
      savePy.onclick = () => downloadPython(prog.filename, prog.code);
      const note = document.createElement('p');
      note.className = 'make-program-note';
      note.textContent = prog.disclaimer;
      footer.append(savePy, note);
    }
  }

  if (busy && busyMessage) {
    const progress = document.createElement('p');
    progress.className = 'make-progress';
    progress.setAttribute('role', 'status');
    progress.textContent = busyMessage;
    footer.append(progress);
  }

  const submit = document.createElement('button');
  submit.type = 'button';
  submit.id = 'make-submit';
  submit.className = 'primary make-submit';
  submit.textContent = busy ? 'Making' : 'Make it';
  submit.disabled = busy;
  submit.onclick = () => {
    const current = validateMakeState(getState(), optionCatalog, parts);
    if (!current.ok) {
      onUpdateState(cur => ({ ...cur }));
      return;
    }
    onMake(current.wish, current.result);
  };
  footer.append(submit);
  wrap.append(footer);

  return wrap;
}

function renderBlockCard(
  draft: MakeBlockDraft,
  index: number,
  state: MakeState,
  optionCatalog: OptionCatalog,
  validation: MakeValidation,
  busy: boolean,
  onUpdateState: (update: (current: MakeState) => MakeState) => void,
  updateDraft: (key: number, fn: (d: MakeBlockDraft) => MakeBlockDraft) => void,
): HTMLElement {
  const option = optionCatalog.blocks.find(item => item.id === draft.block)!;
  const isSupplyConflict =
    !validation.ok &&
    validation.target.place === 'supply' &&
    validation.target.blockKeys.includes(draft.key);
  const isBlockError =
    !validation.ok &&
    validation.target.place === 'block' &&
    validation.target.blockKey === draft.key;

  const card = document.createElement('div');
  card.className = 'make-block';
  card.dataset.blockKey = String(draft.key);
  card.dataset.blockId = draft.block;
  if (isSupplyConflict || isBlockError) card.classList.add('has-error');

  const head = document.createElement('div');
  head.className = 'make-block-head';

  const titleWrap = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = state.blocks.length > 1 ? `${index + 1}. ${option.name}` : option.name;
  const desc = document.createElement('p');
  desc.className = 'make-block-desc';
  desc.textContent = option.description;
  titleWrap.append(title, desc);

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'make-remove';
  removeBtn.textContent = 'Remove';
  removeBtn.setAttribute('aria-label', `Remove ${option.name}`);
  removeBtn.disabled = busy;
  removeBtn.onclick = () => {
    onUpdateState(cur => ({
      ...cur,
      blocks: cur.blocks.filter(item => item.key !== draft.key),
    }));
  };
  head.append(titleWrap, removeBtn);
  card.append(head);

  if (option.ledCountRange) {
    const group = document.createElement('div');
    group.className = 'make-controls';

    const countLabel = document.createElement('label');
    countLabel.className = 'make-field';
    countLabel.textContent = 'LEDs';
    const countSelect = document.createElement('select');
    countSelect.dataset.role = 'led-count';
    countSelect.disabled = busy;
    for (let n = option.ledCountRange.min; n <= option.ledCountRange.max; n++) {
      countSelect.append(new Option(n === 1 ? '1 LED' : `${n} LEDs`, String(n)));
    }
    countSelect.value = String(draft.ledCount);
    countSelect.onchange = () => updateDraft(draft.key, cur => resizeBlockColours(cur, Number(countSelect.value)));
    countLabel.append(countSelect);
    group.append(countLabel);

    const allSame = draft.ledColours.every(colour => colour === draft.ledColours[0]);
    const colourLabel = document.createElement('label');
    colourLabel.className = 'make-field';
    colourLabel.textContent = draft.ledCount === 1 ? 'LED colour' : 'All LED colours';
    const allSelect = document.createElement('select');
    allSelect.dataset.role = 'led-colour-all';
    allSelect.disabled = busy;
    if (!allSame) allSelect.append(new Option('Mixed', 'mixed'));
    for (const entry of optionCatalog.ledColours) {
      allSelect.append(new Option(COLOUR_LABELS[entry.id], entry.id));
    }
    allSelect.value = allSame ? draft.ledColours[0] : 'mixed';
    allSelect.onchange = () => {
      if (allSelect.value === 'mixed') return;
      const chosen = allSelect.value as LedColour;
      updateDraft(draft.key, cur => ({
        ...cur,
        ledColours: Array.from({ length: cur.ledCount }, () => chosen),
      }));
    };
    colourLabel.append(allSelect);
    group.append(colourLabel);

    if (draft.ledCount > 1) {
      const perLed = document.createElement('div');
      perLed.className = 'make-led-list';
      for (let i = 0; i < draft.ledCount; i++) {
        const itemLabel = document.createElement('label');
        itemLabel.className = 'make-field compact';
        itemLabel.textContent = `LED ${i + 1}`;
        const itemSelect = document.createElement('select');
        itemSelect.dataset.role = `led-colour-${i}`;
        itemSelect.disabled = busy;
        for (const entry of optionCatalog.ledColours) {
          itemSelect.append(new Option(COLOUR_LABELS[entry.id], entry.id));
        }
        itemSelect.value = draft.ledColours[i];
        itemSelect.onchange = () => {
          const chosen = itemSelect.value as LedColour;
          updateDraft(draft.key, cur => ({
            ...cur,
            ledColours: cur.ledColours.map((value, idx) => (idx === i ? chosen : value)),
          }));
        };
        itemLabel.append(itemSelect);
        perLed.append(itemLabel);
      }
      group.append(perLed);
    }
    card.append(group);
  }

  if (option.supportsSpeed) {
    const label = document.createElement('label');
    label.className = 'make-field';
    label.textContent = 'Speed';
    const select = document.createElement('select');
    select.dataset.role = 'speed';
    select.disabled = busy;
    for (const preset of optionCatalog.speeds.presets) {
      const hz = preset.hz < 1 ? preset.hz.toFixed(2).replace(/0$/, '') : String(preset.hz);
      select.append(new Option(`${SPEED_LABELS[preset.id]} (${hz} Hz)`, preset.id));
    }
    select.value = draft.speed;
    select.onchange = () => updateDraft(draft.key, cur => ({ ...cur, speed: select.value as SpeedPreset }));
    label.append(select);
    card.append(label);
  }

  if (isBlockError) {
    card.append(makeErrorBox(validation.error, `make-error-block-${draft.key}`));
  }

  return card;
}
