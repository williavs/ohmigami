// Page orchestrator: loads specs and part meshes, coordinates the 3D view and src/hud/ modules.
import { assetUrl } from './asset-url.ts';
import { APP_NAME, APP_SLUG } from './brand.ts';
import { FullBuildRunner } from './build-run.ts';
import { pickCircuitAssets } from './build-transfer.ts';
import { selfPoweredBoardNote } from './checks/complete.ts';
import {
  STILL_RECIPE_BY_SLUG,
  detectCurrentPowerChoice,
  listOptions,
  powerChoicesForSpec,
  swapCircuitSupply,
  type PowerChoiceId,
} from './generate/index.ts';
import { CreditsSheet } from './hud/credits.ts';
import { createPartDrag } from './hud/drag.ts';
import { bindFixButton } from './hud/fix-runner.ts';
import { createDragHint } from './hud/hint.ts';
import { LookSheet } from './hud/look.ts';
import { createPartBar } from './hud/part-bar.ts';
import { PlayController } from './hud/play.ts';
import { type RoomName } from './hud/rooms.ts';
import { DetailsSheet } from './hud/sheet.ts';
import { faultTarget, wireStatus, type WireGap, type WireStatus } from './hud/status.ts';
import { applyRoomPalette, isRoomName, loadSavedRoom, saveRoom } from './hud/theme.ts';
import {
  GALLERY_FACTS,
  GALLERY_FACTS_BY_SLUG,
  GALLERY_TILES,
  WELCOME_HERO,
  WelcomeView,
  galleryStyleForSlug,
} from './hud/welcome.ts';
import { StatusWire } from './hud/wire.ts';
import { kineticExtraPartTypes } from './kinetic/index.ts';
import { runLayoutBatch } from './make/layout-run.ts';
import { renderVariantChips } from './make/picker-grid.ts';
import { MakeSession } from './make/session.ts';
import { MakeSheet } from './make/sheet.ts';
import { createMeshLoader, loadCatalog } from './parts-library.ts';
import { importTackjointProject, isTackjointProject } from './tackjoint/import.ts';
import { canTakeHeaderPins, effectivePartMeta, headerMeshIdsForSpec } from './shelf/headers.ts';
import {
  pinMapBetween,
  swapCandidatesFor,
  swapPartInSpec,
  syncLibraryMetadata,
} from './shelf/swaps.ts';
import { MAX_SPEC_FILE_BYTES, parseAndValidateSpecText, validateSpecObject } from './spec-validate.ts';
import type { PickItem, WirePlanOk, WirePlanRefusal, WiringWorkerClient } from './wiring/index.ts';

import type { Built, RouterStyle, Spec, SpecPart, V3 } from './types.ts';

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
document.title = APP_NAME;

let lazyWiringClient: Promise<WiringWorkerClient> | undefined;
function getWiringWorker(): Promise<WiringWorkerClient> {
  if (!lazyWiringClient) {
    lazyWiringClient = import('./wiring/index.ts').then(mod => new mod.WiringWorkerClient());
  }
  return lazyWiringClient;
}

/** Every error lands on the page so nobody has to open a console. */
function fail(error: unknown) {
  $('#loading').hidden = true;
  const box = $('#error');
  box.hidden = false;
  box.textContent = `Something broke: ${error instanceof Error ? error.message : String(error)}`;
  console.error(error);
}
addEventListener('error', event => fail(event.error ?? event.message));
addEventListener('unhandledrejection', event => fail(event.reason));
if (!document.createElement('canvas').getContext('webgl2')) {
  throw new Error('3D is switched off in this browser. In Chrome: Settings, System, turn on "Use graphics acceleration when available", then restart Chrome.');
}

const { build, isRouterStyle, STYLE_OPTIONS, styleSuitability, turn } = await import('./engine/index.ts');
const { closePowerRunNotes, dangers, NOT_CHECKED, powerWarnings } = await import('./checks/danger.ts');
const { computePowerBudget } = await import('./checks/power-budget.ts');
const { GUIDE_BUILT_KEY, GUIDE_SPEC_KEY, packGuideBuilt } = await import('./guide/handover.ts');
const view = await import('./view.ts');

const MAX_HISTORY = 200;
const fullBuilds = new FullBuildRunner();
let lastLayoutSig = '';
let lastIsFull = false;
let loadToken = 0;

const PHONE = '(max-width: 700px)';
const isPhone = () => matchMedia(PHONE).matches;

const fetchChecked = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status}).`);
  return response;
};

const catalog = await loadCatalog(fetchChecked);
const metas = catalog.metas;
const { meshes, ensureMeshes: loadMeshes } = createMeshLoader(catalog, fetchChecked);
const ensureSpecMeshes = (target: Spec) =>
  loadMeshes([
    ...target.parts.map(part => part.type),
    ...headerMeshIdsForSpec(target, metas),
    ...kineticExtraPartTypes(target.kinetic),
  ]);

type HistoryEntry = {
  specJson: string;
  picks?: [string, number][];
};

let spec!: Spec;
let last!: Built;
let lastStatus: WireStatus | undefined;
let circuitName = '';
let picked: string | undefined;
let powerError = '';
let powerBusy = false;
const past: HistoryEntry[] = [];
const future: HistoryEntry[] = [];
const times: number[] = [];

let liveMakeToken = 0;
let stopLiveLayout: (() => void) | undefined;
let beforeMakeSnapshot: string | undefined;
let appliedMakePicks: [string, number][] = [];

const dock = $('#dock');
const sheetEl = $('#sheet');
const makeSheetEl = $('#make-sheet');
const lookSheetEl = $('#look-sheet');
const creditsSheetEl = $('#credits-sheet');
const welcomeEl = $('#welcome');
const topBar = $('#top-bar');
const moreButton = $<HTMLButtonElement>('#more');
const extrasMenu = $('#extras');

function activeSideSheet(): HTMLElement | undefined {
  if (detailsSheet.isOpen) return sheetEl;
  if (makeSheet.isOpen) return makeSheetEl;
  if (lookSheet.isOpen) return lookSheetEl;
  if (creditsSheet.isOpen) return creditsSheetEl;
  return undefined;
}

function syncDockHeight() {
  document.documentElement.style.setProperty('--dock-height', `${Math.ceil(dock.getBoundingClientRect().height)}px`);
}
new ResizeObserver(syncDockHeight).observe(dock);

let frameOnly = false;
function measureCovered() {
  if (frameOnly) return { top: 0, right: 0, bottom: 0, left: 0 };
  const phone = isPhone();
  const top = Math.ceil(topBar.getBoundingClientRect().bottom) + 8;
  if (!welcomeEl.hidden) {
    const welcomeTop = welcomeEl.getBoundingClientRect().top;
    return { top, right: 0, left: 0, bottom: Math.max(0, Math.ceil(innerHeight - welcomeTop) + 10) };
  }
  const dockTop = dock.getBoundingClientRect().top;
  const openSheet = activeSideSheet();
  if (phone) {
    const bottomEdge = openSheet ? Math.min(dockTop, openSheet.getBoundingClientRect().top) : dockTop;
    return { top, right: 0, left: 0, bottom: Math.max(0, Math.ceil(innerHeight - bottomEdge) + 8) };
  }
  const left = openSheet ? Math.ceil(openSheet.getBoundingClientRect().right) + 12 : 0;
  const bottom = Math.max(0, Math.ceil(innerHeight - dockTop) + 8);
  return { top, right: 0, left, bottom };
}

function focusGap(gap: WireGap) {
  statusWire.setActiveGap(gap.id);
  detailsSheet.openForGap(gap);
  syncDockHeight();
  const target = faultTarget(gap, last);
  if (target) view.focus(target);
  else view.refreshFreeArea();
}

const detailsSheet = new DetailsSheet(
  {
    sheet: sheetEl,
    toggleButton: $<HTMLButtonElement>('#details'),
    closeButton: $<HTMLButtonElement>('#sheet-close'),
    dangerBox: $('#danger'),
    powerPanel: $('#power-panel'),
    uncheckedEl: $('#unchecked'),
    weakList: $<HTMLUListElement>('#weak'),
    spacingDetails: $<HTMLDetailsElement>('#spacing-notes'),
    spacingSummary: $('#spacing-notes-summary'),
    spacingList: $<HTMLUListElement>('#spacing-list'),
    faultsList: $<HTMLUListElement>('#faults'),
    partBox: $('#part'),
    fixButton: $<HTMLButtonElement>('#fix'),
    guideButton: $<HTMLButtonElement>('#guide'),
    fixedEl: $('#fixed'),
  },
  {
    onSelectGap: focusGap,
    onVisibilityChange: open => {
      if (open) {
        makeSheet.setOpen(false);
        lookSheet.setOpen(false);
        creditsSheet.setOpen(false);
      }
      if (!open) statusWire.setActiveGap(undefined);
      syncDockHeight();
      view.refreshFreeArea();
    },
  },
);

/** Dangers of the last full check. Quick routes while dragging are rough, so they never switch the warning on or off. */
let checkedDangers: { circuit: string; messages: string[] } | undefined;
const circuitParts = () => spec.parts.map(part => `${part.id}:${part.type}`).join();
const settledDangers = () => checkedDangers?.circuit === circuitParts() ? checkedDangers.messages : [];

function setCheckingStatus() {
  if (!last) return;
  lastIsFull = false;
  const pendingStatus = wireStatus(last, settledDangers(), { checking: true });
  lastStatus = pendingStatus;
  statusWire.update(pendingStatus, { animateClose: false });
  detailsSheet.update(pendingStatus, { uncheckedText: NOT_CHECKED, weak: [], spacing: [] });
}

function applyResistorLabelOverride(targetSpec: Spec, value: string | undefined) {
  if (!value || value === 'Auto') return;
  for (const part of targetSpec.parts) {
    if (!part.wiring_helper && (part.type === 'resistor' || part.type.startsWith('kc-r-'))) {
      part.label = value;
    }
  }
}

async function applyLiveMake(
  picks: PickItem[],
  options: { resistorValue?: string },
): Promise<WirePlanOk | WirePlanRefusal | undefined> {
  if (picks.length === 0) return undefined;
  const token = ++liveMakeToken;
  stopLiveLayout?.();
  stopLiveLayout = undefined;
  makeSession.cancelSearch();
  fixRunner.stop();
  fullBuilds.cancel();
  setCheckingStatus();

  const client = await getWiringWorker();
  const planned = await client.plan(picks, metas, { autoAddBoard: true });
  if (token !== liveMakeToken) return undefined;
  if (!planned.ok) {
    if (last) {
      const restored = wireStatus(last, dangers(spec, last), { checking: false });
      lastStatus = restored;
      lastIsFull = true;
      statusWire.update(restored, { animateClose: false });
    }
    return planned;
  }

  applyResistorLabelOverride(planned.spec, options.resistorValue);
  await ensureSpecMeshes(planned.spec);
  if (token !== liveMakeToken) return undefined;

  const { parts: pickedMetas, meshes: pickedMeshes } = pickCircuitAssets(planned.spec, metas, meshes);
  const { stop, result } = runLayoutBatch({
    spec: planned.spec,
    parts: pickedMetas,
    meshes: pickedMeshes,
    baseSeed: 1,
    earlyStop: true,
  });
  stopLiveLayout = stop;
  const batch = await result;
  if (stopLiveLayout === stop) stopLiveLayout = undefined;
  if (token !== liveMakeToken || !batch) return undefined;

  const chosen = batch.clean[0] ?? batch.best;
  const beforeJson = JSON.stringify(spec);
  if (beforeMakeSnapshot === undefined) beforeMakeSnapshot = beforeJson;
  keep(beforeJson, appliedMakePicks.map(([t, c]) => [t, c]));
  appliedMakePicks = picks.map(p => [p.type, p.count]);

  $('#error').hidden = true;
  playController.stopImmediately();
  spec = syncLibraryMetadata(structuredClone(chosen.spec), catalog);
  circuitName = 'your-circuit';
  showCircuitName(circuitName);
  picked = undefined;
  const dia = Math.min(3, Math.max(1, Number(spec.defaults?.wire_dia_mm) || 1));
  spec.defaults = { ...spec.defaults, wire_dia_mm: dia };
  $<HTMLInputElement>('#dia').value = String(dia);
  showStyle();
  view.setParts(spec.parts, meshes, metas);
  view.pick(undefined);
  const weakMessages = [...powerWarnings(chosen.spec, chosen.built), ...chosen.weakMessages];
  applyFullResult(chosen.built, chosen.dangerMessages, weakMessages, true, false);
  view.ensureInView(true);
  makeSheet.showLastWiring(planned);
  if (planned.lines[0]) {
    detailsSheet.setFixedMessage(`${planned.lines[0]}.`);
  }
  syncDockHeight();
  return planned;
}

function handleClearMake() {
  const token = ++liveMakeToken;
  stopLiveLayout?.();
  stopLiveLayout = undefined;
  const restore = beforeMakeSnapshot;
  beforeMakeSnapshot = undefined;
  const prevPicks = appliedMakePicks;
  appliedMakePicks = [];
  if (!restore) return;
  const before = JSON.stringify(spec);
  if (before === restore) return;
  const nextSpec = syncLibraryMetadata(JSON.parse(restore) as Spec, catalog);
  ensureSpecMeshes(nextSpec)
    .then(() => {
      if (token !== liveMakeToken) return;
      keep(before, prevPicks);
      spec = nextSpec;
      picked = undefined;
      showStyle();
      view.setParts(spec.parts, meshes, metas);
      view.pick(undefined);
      update(false, true);
      view.ensureInView(true);
    })
    .catch(fail);
}

async function applyAddOnePartToCurrent(
  typeId: string,
  options: { resistorValue?: string },
): Promise<WirePlanOk | WirePlanRefusal | undefined> {
  if (!spec) return undefined;
  const token = ++loadToken;
  setCheckingStatus();
  const before = JSON.stringify(spec);
  const client = await getWiringWorker();
  const planned = await client.rewire(spec, { action: 'add', type: typeId }, metas);
  if (token !== loadToken) return undefined;
  if (!planned.ok) {
    if (last) {
      const restored = wireStatus(last, dangers(spec, last), { checking: false });
      lastStatus = restored;
      lastIsFull = true;
      statusWire.update(restored, { animateClose: false });
    }
    return planned;
  }
  if (options.resistorValue && options.resistorValue !== 'Auto' && (typeId === 'resistor' || typeId.startsWith('kc-r-'))) {
    const addedPart = [...planned.spec.parts].reverse().find(p => !p.wiring_helper && p.type === typeId);
    if (addedPart) addedPart.label = options.resistorValue;
  }
  await ensureSpecMeshes(planned.spec);
  if (token !== loadToken) return undefined;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(before);
  spec = syncLibraryMetadata(planned.spec, catalog);
  picked = undefined;
  view.setParts(spec.parts, meshes, metas);
  view.pick(undefined);
  update(false, true);
  view.ensureInView(true);
  makeSheet.showLastWiring(planned);
  detailsSheet.setFixedMessage(
    `Added ${catalog.byId[typeId]?.name ?? typeId} and re-wired (${spec.parts.length} parts). Undo takes it back.`,
  );
  syncControls();
  syncDockHeight();
  return planned;
}

async function applyRemoveTypeFromCurrent(typeId: string): Promise<WirePlanOk | WirePlanRefusal | undefined> {
  if (!spec) return undefined;
  const target = [...spec.parts].reverse().find(p => !p.wiring_helper && p.type === typeId);
  if (!target) return undefined;
  const token = ++loadToken;
  setCheckingStatus();
  const before = JSON.stringify(spec);
  const client = await getWiringWorker();
  const planned = await client.rewire(spec, { action: 'remove', partId: target.id }, metas);
  if (token !== loadToken) return undefined;
  if (!planned.ok) {
    if (last) {
      const restored = wireStatus(last, dangers(spec, last), { checking: false });
      lastStatus = restored;
      lastIsFull = true;
      statusWire.update(restored, { animateClose: false });
    }
    return planned;
  }
  await loadMeshes(planned.spec.parts.map(part => part.type));
  if (token !== loadToken) return undefined;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(before);
  spec = syncLibraryMetadata(planned.spec, catalog);
  picked = undefined;
  view.setParts(spec.parts, meshes);
  view.pick(undefined);
  update(false, true);
  view.ensureInView(true);
  makeSheet.showLastWiring(planned);
  syncControls();
  syncDockHeight();
  return planned;
}

async function applySwapCurrentVariant(fromTypeId: string, toTypeId: string, explicitPartId?: string) {
  if (!spec || fromTypeId === toTypeId) return;
  const target = explicitPartId
    ? spec.parts.find(p => p.id === explicitPartId)
    : [...spec.parts].reverse().find(p => !p.wiring_helper && p.type === fromTypeId);
  if (!target) return;
  if (pinMapBetween(target.type, toTypeId, catalog)) {
    await applySwap(target.id, toTypeId);
    return;
  }
  // Pin count or pin layout changed (e.g. 2-pin LED -> 4-pin RGB LED): rewire atomically with one undo entry.
  const token = ++loadToken;
  setCheckingStatus();
  const before = JSON.stringify(spec);
  const client = await getWiringWorker();
  const removed = await client.rewire(spec, { action: 'remove', partId: target.id }, metas);
  if (token !== loadToken || !removed.ok) return;
  const added = await client.rewire(removed.spec, { action: 'add', type: toTypeId }, metas);
  if (token !== loadToken || !added.ok) return;
  await loadMeshes(added.spec.parts.map(p => p.type));
  if (token !== loadToken) return;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(before);
  spec = syncLibraryMetadata(added.spec, catalog);
  picked = undefined;
  view.setParts(spec.parts, meshes);
  view.pick(undefined);
  update(false, true);
  view.ensureInView(true);
  syncControls();
  syncDockHeight();
}

function applySetResistorValue(value: string, explicitPartId?: string) {
  if (!spec) return;
  const target = explicitPartId
    ? spec.parts.find(p => p.id === explicitPartId)
    : [...spec.parts].reverse().find(p => !p.wiring_helper && (p.type === 'resistor' || p.type.startsWith('kc-r-')));
  if (!target) return;
  const nextLabel = value === 'Auto' ? '330 ohm' : value;
  if (target.label === nextLabel) return;
  keep(JSON.stringify(spec));
  target.label = nextLabel;
  detailsSheet.setFixedMessage(
    value === 'Auto'
      ? 'Resistor value set to Auto (the app chooses it for the circuit).'
      : `Resistor value set to ${value}.`,
  );
  syncControls();
  syncDockHeight();
}

async function applyRemovePickedPart() {
  if (!spec || !picked) return;
  const target = spec.parts.find(candidate => candidate.id === picked);
  if (!target) return;
  const token = ++loadToken;
  const before = JSON.stringify(spec);
  const client = await getWiringWorker();
  const planned = await client.rewire(spec, { action: 'remove', partId: target.id }, metas);
  if (token !== loadToken) return;
  if (!planned.ok) {
    detailsSheet.setFixedMessage(planned.error);
    syncDockHeight();
    return;
  }
  await ensureSpecMeshes(planned.spec);
  if (token !== loadToken) return;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(before);
  spec = syncLibraryMetadata(planned.spec, catalog);
  picked = undefined;
  view.setParts(spec.parts, meshes, metas);
  view.pick(undefined);
  update(false, true);
  view.ensureInView(true);
  makeSheet.showLastWiring(planned);
  detailsSheet.setFixedMessage(
    `Removed ${target.label ?? target.id} and re-wired (${spec.parts.length} parts). Undo takes it back.`,
  );
  syncControls();
  syncDockHeight();
}

const makeSheet = new MakeSheet(
  {
    sheet: makeSheetEl,
    toggleButton: $<HTMLButtonElement>('#make-open'),
    partsButton: $<HTMLButtonElement>('#parts-open'),
    closeButton: $<HTMLButtonElement>('#make-close'),
    dragHandle: $<HTMLButtonElement>('#make-drag-handle'),
    titleEl: $('#make-title'),
    searchInput: $<HTMLInputElement>('#pick-search'),
    body: $('#make-body'),
    tray: $('#make-tray'),
  },
  catalog,
  {
    isPhone,
    loadMesh: async id => {
      await loadMeshes([id]);
      return meshes[id];
    },
    onVisibilityChange: open => {
      if (open) {
        welcomeView.setOpen(false);
        detailsSheet.setOpen(false);
        lookSheet.setOpen(false);
        creditsSheet.setOpen(false);
        setMoreOpen(false);
      }
      syncDockHeight();
      view.refreshFreeArea();
    },
    onHeightChange: () => {
      view.refreshFreeArea();
    },
    onMake: (_wish, generated) => {
      makeSession.start(generated.spec).then(shown => {
        if (shown) makeSheet.setOpen(false);
      }).catch(error => {
        makeSheet.setBusy(false, '');
        fail(error);
      });
    },
    onMakeKinetic: (kineticSpec, slug) => {
      makeSheet.setBusy(true, 'Building moving sculpture');
      loadCircuit(kineticSpec, slug, false)
        .then(() => {
          makeSheet.setBusy(false, '');
          makeSheet.setOpen(false);
          detailsSheet.setFixedMessage(`Ready: ${kineticSpec.title ?? slug}. Press Play to watch it move.`);
          syncDockHeight();
        })
        .catch(error => {
          makeSheet.setBusy(false, '');
          fail(error);
        });
    },
    onLiveMake: applyLiveMake,
    onClearMake: handleClearMake,
    onAddToCurrent: applyAddOnePartToCurrent,
    onRemoveFromCurrent: applyRemoveTypeFromCurrent,
    onSwapCurrentVariant: (fromTypeId, toTypeId) => applySwapCurrentVariant(fromTypeId, toTypeId),
    onSetResistorValue: value => applySetResistorValue(value),
    onApplySwap: applySwap,
    getCurrentCircuitPartCounts: () => {
      const counts = new Map<string, number>();
      if (!spec) return counts;
      for (const part of spec.parts) {
        if (part.wiring_helper) continue;
        counts.set(part.type, (counts.get(part.type) ?? 0) + 1);
      }
      return counts;
    },
  },
);

function openSwapForPart(part: SpecPart) {
  const candidates = swapCandidatesFor(part.type, catalog);
  if (!candidates.length) return;
  makeSheet.openForSwap(part.id, `Swap ${part.label ?? part.id}`, candidates.map(entry => entry.id));
}

async function applySwap(partId: string, newType: string) {
  if (!spec) return;
  const token = ++loadToken;
  const before = JSON.stringify(spec);
  const nextSpec = swapPartInSpec(spec, partId, newType, catalog, view.TABLE);
  await ensureSpecMeshes(nextSpec);
  if (token !== loadToken) return;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(before);
  spec = nextSpec;
  picked = partId;
  view.setParts(spec.parts, meshes, metas);
  view.pick(picked);
  update(false, true);
  view.ensureInView(true);
  const swapped = spec.parts.find(part => part.id === partId);
  const entry = catalog.byId[newType];
  detailsSheet.setFixedMessage(
    `Swapped ${swapped?.label ?? partId} to ${entry?.name ?? newType}. Undo takes it back.`,
  );
  syncControls();
  syncDockHeight();
}

let currentRoom: RoomName = loadSavedRoom();
function setRoom(room: RoomName, persist = true) {
  currentRoom = room;
  if (persist) saveRoom(room);
  applyRoomPalette(room);
  view.surround(room);
  makeSheet.setRoom(room);
  lookSheet.refresh();
}

function setStyle(style: RouterStyle, recordHistory = true) {
  if (!spec || !isRouterStyle(style)) return;
  const check = styleSuitability(spec, metas, style);
  if (!check.ok) return;
  if (recordHistory) keep(JSON.stringify(spec));
  spec.config = { ...spec.config, style };
  update(false, true);
  view.ensureInView(true);
  lookSheet.refresh();
}

const lookSheet = new LookSheet(
  {
    sheet: lookSheetEl,
    toggleButton: $<HTMLButtonElement>('#look-open'),
    closeButton: $<HTMLButtonElement>('#look-close'),
    body: $('#look-body'),
  },
  {
    getSpec: () => spec,
    getBuilt: () => last,
    getMetas: () => metas,
    getMeshes: () => meshes,
    getRoom: () => currentRoom,
    getSculptureStyle: () => {
      const tileStyle = galleryStyleForSlug(circuitName);
      if (tileStyle && spec && styleSuitability(spec, metas, tileStyle).ok) return tileStyle;
      return 'minimal';
    },
    onSelectStyle: style => setStyle(style, true),
    onSelectRoom: room => setRoom(room, true),
    onVisibilityChange: open => {
      if (open) {
        detailsSheet.setOpen(false);
        makeSheet.setOpen(false);
        creditsSheet.setOpen(false);
        setMoreOpen(false);
      }
      syncDockHeight();
      view.refreshFreeArea();
    },
  },
);
const creditsSheet = new CreditsSheet(
  {
    sheet: creditsSheetEl,
    openButton: $<HTMLButtonElement>('#credits-open'),
    closeButton: $<HTMLButtonElement>('#credits-close'),
    summaryList: $<HTMLUListElement>('#credits-parts-summary'),
  },
  open => {
    if (open) {
      detailsSheet.setOpen(false);
      makeSheet.setOpen(false);
      lookSheet.setOpen(false);
      setMoreOpen(false);
    }
    syncDockHeight();
    view.refreshFreeArea();
  },
);
creditsSheet.setPartCredits(catalog.entries);

function partTypeSignature(target: Spec): string {
  return target.parts.map(part => `${part.id}:${part.type}${part.header_pins ? ':hdr' : ''}`).join('|');
}

function layoutSignature(target: Spec): string {
  return JSON.stringify({
    parts: target.parts.map(part => [part.id, part.type, part.pos, part.rot ?? null, Boolean(part.header_pins)]),
    nets: target.nets.map(net => [net.name, net.pins]),
    dia: target.defaults?.wire_dia_mm ?? 1,
    style: target.config?.style ?? 'minimal',
  });
}

const makeSession = new MakeSession($<HTMLButtonElement>('#another'), {
  getMetas: () => metas,
  getMeshes: () => meshes,
  ensureMeshes: loadMeshes,
  onBusyChange: (busy, message) => {
    makeSheet.setBusy(busy, message);
    syncDockHeight();
  },
  onShowFirst: async (candidate, slug, note) => {
    const weakMessages = [...closePowerRunNotes(candidate.built), ...powerWarnings(candidate.spec, candidate.built), ...candidate.weakMessages];
    await loadCircuit(candidate.spec, slug, true, {
      built: candidate.built,
      dangerMessages: candidate.dangerMessages,
      weakMessages,
    });
    detailsSheet.setFixedMessage(note);
    syncDockHeight();
  },
  onShowAnother: (candidate, note) => {
    $('#error').hidden = true;
    const prevSig = partTypeSignature(spec);
    keep(JSON.stringify(spec));
    const currentDia = spec.defaults?.wire_dia_mm ?? 1;
    const currentStyle = spec.config?.style;
    const sameRouteSettings =
      currentDia === Math.max(1, candidate.spec.defaults?.wire_dia_mm ?? 1) &&
      (!currentStyle || currentStyle === (candidate.spec.config?.style ?? 'minimal'));
    spec = syncLibraryMetadata(structuredClone(candidate.spec), catalog);
    spec.defaults = { ...spec.defaults, wire_dia_mm: currentDia };
    if (currentStyle) spec.config = { ...spec.config, style: currentStyle };
    picked = undefined;
    if (partTypeSignature(spec) !== prevSig) {
      view.setParts(spec.parts, meshes, metas);
    }
    view.pick(undefined);
    showStyle();
    update(
      false,
      true,
      false,
      sameRouteSettings
        ? {
          built: candidate.built,
          dangerMessages: candidate.dangerMessages,
          weakMessages: [...closePowerRunNotes(candidate.built), ...powerWarnings(candidate.spec, candidate.built), ...candidate.weakMessages],
        }
        : undefined,
    );
    view.ensureInView(true);
    detailsSheet.setFixedMessage(note);
    syncDockHeight();
  },
  onStatusText: text => {
    detailsSheet.setFixedMessage(text);
    syncDockHeight();
  },
  onError: fail,
});

const statusWire = new StatusWire($('#status-wire'), $('#count'), {
  onSelectGap: focusGap,
  onToggleDetails: () => detailsSheet.setOpen(!detailsSheet.isOpen),
});

let stillDirty = false;
const playController = new PlayController(
  {
    playButton: $<HTMLButtonElement>('#play'),
    speedWrap: $('#play-speed-wrap'),
    speedInput: $<HTMLInputElement>('#play-speed'),
    speedValueEl: $('#play-speed-value'),
  },
  {
    getSpec: () => spec,
    getBuilt: () => last,
    getCircuitName: () => circuitName,
    isPhone,
    onPoseFrame: (pose, closed) => view.showKineticPose(pose, closed),
    onStillLights: frame => {
      stillDirty = true;
      view.showStillLights(frame);
    },
    onRestoreBuild: () => {
      view.clearPlayLighting();
      if (stillDirty) view.showStillLights();
      stillDirty = false;
      if (last) view.show(last, false);
    },
    onStatusMessage: text => {
      detailsSheet.setFixedMessage(text);
      syncDockHeight();
    },
  },
);

function syncSaveNote() {
  const note = $('#save-lib-note');
  note.hidden = true;
  note.textContent = '';
}

const removePartButton = $<HTMLButtonElement>('#remove-part');
removePartButton.onclick = () => {
  applyRemovePickedPart().catch(fail);
};

function syncPowerPanel() {
  if (!spec) {
    detailsSheet.showPower(undefined);
    return;
  }
  const budget = computePowerBudget(spec, last ?? { nets: [] });
  const selfNote = selfPoweredBoardNote(spec);
  const cmos555Note = spec.parts.some(p => p.type === 'ne555' && /tlc555|cmos/i.test(p.label ?? ''))
    ? 'Uses a CMOS 555 (TLC555 or ICM7555, runs from 2 V; a standard NE555P needs 4.5 V).'
    : null;
  const canAddProtection =
    !spec.kinetic &&
    spec.parts.some(p => p.type === 'cell18650' || p.type.startsWith('cell18650-')) &&
    !spec.parts.some(p => p.type === 'af-2465-powerboost-1000c');
  const whatItDoes = spec.description ?? STILL_RECIPE_BY_SLUG[circuitName]?.oneLine ?? null;
  detailsSheet.showPower({
    whatItDoes,
    selfPoweredNote: selfNote,
    summaryLine: budget.summaryLine,
    cmos555Note,
    canSwitch: !spec.kinetic,
    currentChoice: detectCurrentPowerChoice(spec),
    choices: powerChoicesForSpec(spec),
    canAddProtection,
    busy: powerBusy,
    error: powerError || undefined,
    onChoose: choice => { applyPowerChoice(choice).catch(fail); },
    onAddProtection: () => { applyPowerChoice('18650-protected-5v').catch(fail); },
  });
}

async function applyPowerChoice(nextChoice: PowerChoiceId) {
  if (!spec || spec.kinetic || powerBusy) return;
  const swapped = swapCircuitSupply(spec, nextChoice, metas, circuitName);
  if (!swapped.ok) {
    powerError = swapped.error;
    syncPowerPanel();
    syncDockHeight();
    return;
  }
  powerError = '';
  powerBusy = true;
  syncPowerPanel();
  const token = ++loadToken;
  const before = JSON.stringify(spec);
  try {
    await ensureSpecMeshes(swapped.spec);
    if (token !== loadToken) return;
    const pickedAssets = pickCircuitAssets(swapped.spec, metas, meshes);
    const layoutRun = runLayoutBatch({
      spec: swapped.spec,
      parts: pickedAssets.parts,
      meshes: pickedAssets.meshes,
      baseSeed: 1,
      count: 3,
      budgetMs: 1200,
      earlyStop: true,
    });
    const batch = await layoutRun.result;
    if (token !== loadToken || !batch) return;
    const chosen = batch.clean[0] ?? batch.best;
    makeSession.cancelSearch();
    fixRunner.stop();
    keep(before);
    spec = syncLibraryMetadata(structuredClone(chosen.spec), catalog);
    picked = undefined;
    showStyle();
    view.setParts(spec.parts, meshes, metas);
    view.pick(undefined);
    const weakMsgs = [...powerWarnings(spec, chosen.built), ...chosen.weakMessages];
    update(false, true, false, {
      built: chosen.built,
      dangerMessages: chosen.dangerMessages,
      weakMessages: weakMsgs,
    });
    view.ensureInView(true);
    detailsSheet.setFixedMessage(`${swapped.note} Undo takes it back.`);
  } finally {
    if (token === loadToken) {
      powerBusy = false;
      syncPowerPanel();
      syncDockHeight();
    }
  }
}

async function toggleHeaderPins(partId: string, enabled: boolean) {
  if (!spec) return;
  const target = spec.parts.find(candidate => candidate.id === partId);
  const meta = target ? metas[target.type] : undefined;
  if (!target || !canTakeHeaderPins(meta)) return;
  if (Boolean(target.header_pins) === enabled) return;
  const token = ++loadToken;
  if (enabled) {
    const previewSpec: Spec = { ...spec, parts: spec.parts.map(p => (p.id === partId ? { ...p, header_pins: true } : p)) };
    await ensureSpecMeshes(previewSpec);
    if (token !== loadToken) return;
  }
  const currentTarget = spec.parts.find(candidate => candidate.id === partId);
  if (!currentTarget) return;
  const before = JSON.stringify(spec);
  if (enabled) currentTarget.header_pins = true;
  else delete currentTarget.header_pins;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(before);
  view.setParts(spec.parts, meshes, metas);
  view.pick(picked);
  const currentRot = (last?.parts.find(candidate => candidate.id === currentTarget.id)?.rot ?? currentTarget.rot ?? [0, 0, 0]) as V3;
  pose(currentTarget, currentTarget.pos, currentRot);
  update(false, true);
  syncControls();
  view.ensureInView(true);
}

function syncControls() {
  const part = spec?.parts.find(candidate => candidate.id === picked);
  $<HTMLButtonElement>('#turn').disabled = !part;
  $<HTMLButtonElement>('#undo').disabled = past.length === 0;
  $<HTMLButtonElement>('#redo').disabled = future.length === 0;
  const nonHelperCount = spec ? spec.parts.filter(p => !p.wiring_helper).length : 0;
  const canRemove = Boolean(part && !part.wiring_helper && nonHelperCount > 1);
  removePartButton.hidden = !canRemove;
  const canSwap = Boolean(part && swapCandidatesFor(part.type, catalog).length > 0);
  const canHeaders = Boolean(part && canTakeHeaderPins(metas[part.type]));
  let variantsEl: HTMLElement | undefined;
  if (part) {
    const family = makeSheet.findFamily(part.type);
    if (family && (family.variants.length > 1 || family.resistorValues)) {
      variantsEl = renderVariantChips(
        {
          family,
          activePartId: part.type,
          resistorValue: family.resistorValues ? (part.label ?? 'Auto') : undefined,
        },
        {
          onChooseVariant: (_fam, fromId, toId) => {
            applySwapCurrentVariant(fromId, toId, part.id).catch(fail);
          },
          onChooseResistorValue: val => applySetResistorValue(val, part.id),
        },
      );
    }
  }
  detailsSheet.showPart(part, part ? metas[part.type] : undefined, {
    canSwap,
    onSwap: part ? () => openSwapForPart(part) : undefined,
    canHeaderPins: canHeaders,
    onToggleHeaderPins: part ? enabled => { toggleHeaderPins(part.id, enabled).catch(fail); } : undefined,
    variantsEl,
  });
  syncPowerPanel();
  syncSaveNote();
  playController.syncControls();
  lookSheet.refresh();
}

const keep = (snapshot: string, picksSnapshot?: [string, number][]) => {
  past.push({ specJson: snapshot, picks: picksSnapshot });
  if (past.length > MAX_HISTORY) past.shift();
  future.length = 0;
};

/** Place a part without letting it sink through the table. A turn of 0,0,0 lets the harness auto-turn screens, so keep an explicit 360. */
function pose(part: SpecPart, pos: V3, rot: V3) {
  part.rot = rot.some(value => value) ? rot : [0, 0, 360];
  const minZ = Math.ceil((view.TABLE - view.low(part.id, rot)) * 1000) / 1000;
  part.pos = [pos[0], pos[1], Math.min(200, Math.max(pos[2], minZ))];
}

type PrecomputedFull = { built: Built; dangerMessages: string[]; weakMessages?: string[] };

function applyFullResult(
  built: Built,
  dangerMessages: string[],
  weakMessages: string[],
  glide: boolean,
  animateClose: boolean,
) {
  last = built;
  lastLayoutSig = layoutSignature(spec);
  lastIsFull = true;
  view.show(last, glide);

  checkedDangers = { circuit: circuitParts(), messages: dangerMessages };
  const status = wireStatus(last, dangerMessages, { checking: false });
  lastStatus = status;
  const uncheckedInfo = last.kinetic
    ? `${last.kinetic.summary} ${last.kinetic.safetyNotes.join(' ')} ${NOT_CHECKED}`
    : NOT_CHECKED;
  const spacingNotes = closePowerRunNotes(last);
  const remainingSpacing = new Map<string, number>();
  for (const note of spacingNotes) {
    remainingSpacing.set(note, (remainingSpacing.get(note) ?? 0) + 1);
  }
  const nonSpacingWarnings: string[] = [];
  for (const msg of weakMessages) {
    const count = remainingSpacing.get(msg) ?? 0;
    if (count > 0) remainingSpacing.set(msg, count - 1);
    else nonSpacingWarnings.push(msg);
  }
  statusWire.update(status, { animateClose });
  detailsSheet.update(status, { uncheckedText: uncheckedInfo, weak: nonSpacingWarnings, spacing: spacingNotes });
  const kInfo = last.kinetic ? ` ${last.kinetic.summary}` : '';
  const timedNote = last.timedOut ? ' Routing did not finish within the safety time limit.' : '';
  $('#foot').textContent = `Drag a part to move it. Drag the background to turn the view. Tap a part for height and tilt.${kInfo}${timedNote}`;
  if (last.timedOut) {
    detailsSheet.setFixedMessage('Routing did not finish within the safety limit; try moving parts slightly apart.');
  }
  playController.syncControls();
  syncControls();
  syncDockHeight();
}

function update(
  fast = false,
  glide = true,
  animateClose = false,
  precomputed?: PrecomputedFull,
) {
  if (precomputed) {
    fullBuilds.cancel();
    applyFullResult(
      precomputed.built,
      precomputed.dangerMessages,
      precomputed.weakMessages ?? [
        ...closePowerRunNotes(precomputed.built),
        ...powerWarnings(spec, precomputed.built),
      ],
      glide,
      animateClose,
    );
    return;
  }

  const sig = layoutSignature(spec);
  if (fast) {
    fullBuilds.cancel();
    const started = performance.now();
    // Main-thread fast preview omits triangle meshes; exact through-body mesh checks run in the full-build worker.
    last = build(spec, metas, { mode: 'fast', arrange: false, prev: last });
    lastLayoutSig = sig;
    lastIsFull = false;
    const elapsedMs = performance.now() - started;
    times.push(elapsedMs);
    view.show(last, glide);

    const status = wireStatus(last, settledDangers(), { checking: true });
    lastStatus = status;
    const uncheckedInfo = last.kinetic
      ? `${last.kinetic.summary} ${last.kinetic.safetyNotes.join(' ')} ${NOT_CHECKED}`
      : NOT_CHECKED;
    statusWire.update(status, { animateClose });
    detailsSheet.update(status, { uncheckedText: uncheckedInfo, weak: [], spacing: [] });
    $('#foot').textContent = 'Drag a part to move it. Drag the background to turn the view. Tap a part for height and tilt.';
    playController.syncControls();
    return;
  }

  // Show fast routes immediately (or keep the already-shown fast route from the last drag step),
  // then run the full build + checks off the main thread.
  if (!last || lastLayoutSig !== sig) {
    last = build(spec, metas, { mode: 'fast', arrange: false, prev: last });
    lastLayoutSig = sig;
    lastIsFull = false;
    view.show(last, glide);
  } else {
    lastIsFull = false;
  }

  const pendingStatus = wireStatus(last, settledDangers(), { checking: true });
  lastStatus = pendingStatus;
  const uncheckedInfo = last.kinetic
    ? `${last.kinetic.summary} ${last.kinetic.safetyNotes.join(' ')} ${NOT_CHECKED}`
    : NOT_CHECKED;
  statusWire.update(pendingStatus, { animateClose: false });
  detailsSheet.update(pendingStatus, { uncheckedText: uncheckedInfo, weak: [], spacing: [] });
  $('#foot').textContent = 'Drag a part to move it. Drag the background to turn the view. Tap a part for height and tilt. Checking routes';
  playController.syncControls();
  syncControls();
  syncDockHeight();

  const snapshotSpec = structuredClone(spec);
  fullBuilds.run(snapshotSpec, metas, meshes).then(result => {
    if (!result || !spec || layoutSignature(spec) !== sig) return;
    applyFullResult(result.built, result.dangerMessages, result.weakMessages, glide, animateClose);
  }).catch(fail);
}

function turnPicked() {
  const part = spec.parts.find(candidate => candidate.id === picked);
  const builtPart = last.parts.find(candidate => candidate.id === picked);
  if (!part || !builtPart) return;
  makeSession.cancelSearch();
  fixRunner.stop();
  keep(JSON.stringify(spec));
  pose(part, part.pos, turn(builtPart.rot, 1));
  update(false, true);
  view.ensureInView(true);
}

const partDrag = createPartDrag({
  canvas: view.canvas,
  setOrbitEnabled: enabled => { view.orbit.enabled = enabled; },
  hit: view.hit,
  onPlane: view.onPlane,
  getSpec: () => spec,
  onPick: id => {
    if (id) welcomeView.setOpen(false);
    picked = id;
    view.pick(picked);
    syncControls();
    syncDockHeight();
  },
  onDragStart: () => {
    times.length = 0;
    makeSession.cancelSearch();
    fixRunner.stop();
    dragHint.syncPosition();
  },
  onDragStep: () => {
    dragHint.markDragged();
    update(true, true);
  },
  onDrop: (moved, previousSnapshot) => {
    if (moved) {
      dragHint.markDragged();
      keep(previousSnapshot);
      update(false, true);
      view.ensureInView(true);
    }
  },
  redraw: () => view.draw(),
});

const partBar = createPartBar(
  {
    bar: $('#bar'),
    nameEl: $('#picked-name'),
    turnButton: $<HTMLButtonElement>('#turn'),
    liftButton: $<HTMLButtonElement>('#lift'),
    tiltButton: $<HTMLButtonElement>('#tilt'),
    uprightButton: $<HTMLButtonElement>('#upright'),
    swapButton: $<HTMLButtonElement>('#swap'),
    highEl: $('#high'),
  },
  {
    getSpec: () => spec,
    getBuilt: () => last,
    getPicked: () => picked,
    isDragging: () => partDrag.isDragging(),
    isPhone,
    tableHeight: view.TABLE,
    lowOf: view.low,
    onScreen: view.onScreen,
    roll: view.roll,
    pose,
    turnPicked,
    keep,
    update: (fast = false, glide = true) => update(fast, glide),
    onRelease: () => view.ensureInView(true),
    freeBounds: () => {
      const covered = measureCovered();
      return { left: covered.left, right: innerWidth - covered.right, top: covered.top, bottom: innerHeight - covered.bottom };
    },
    canSwap: part => swapCandidatesFor(part.type, catalog).length > 0,
    onSwap: openSwapForPart,
  },
);

const dragHint = createDragHint($('#drag-hint'), {
  getSpec: () => spec,
  isHiddenByUi: () =>
    frameOnly ||
    !welcomeEl.hidden ||
    Boolean(activeSideSheet()) ||
    !extrasMenu.hidden ||
    Boolean(picked),
  isDragging: () => partDrag.isDragging(),
  onScreen: view.onScreen,
  freeBounds: () => {
    const covered = measureCovered();
    return { left: covered.left, right: innerWidth - covered.right, top: covered.top, bottom: innerHeight - covered.bottom };
  },
});

view.keepClear(measureCovered);
view.onDraw(() => {
  partBar.syncPosition();
  dragHint.syncPosition();
});

/** The wire style is part of the circuit: saved, undone and used by the guide like everything else.
 *  If a loaded circuit asks for a style that does not fit it, fall back cleanly to Spine. */
function showStyle(): string | undefined {
  const wanted: RouterStyle = isRouterStyle(spec.config?.style) ? spec.config.style : 'minimal';
  const check = styleSuitability(spec, metas, wanted);
  let fallbackNote: string | undefined;
  if (!check.ok) {
    const label = STYLE_OPTIONS.find(item => item.id === wanted)?.label ?? wanted;
    spec.config = { ...spec.config, style: 'minimal' };
    fallbackNote = `${label} is not offered here (${check.reason}); switched to Spine.`;
  }
  lookSheet.refresh();
  return fallbackNote;
}

/** The menu always names what is on the table, also a circuit someone made or opened. */
function showCircuitName(called: string) {
  const picker = $<HTMLSelectElement>('#spec');
  picker.querySelector('option[data-own]')?.remove();
  if (![...picker.options].some(option => option.value === called)) {
    const own = new Option('Your circuit', called);
    own.dataset.own = '1';
    picker.prepend(own);
  }
  picker.value = called;
}

async function loadCircuit(
  nextSpec: Spec,
  called: string,
  keepSession = false,
  precomputed?: PrecomputedFull,
) {
  const validated = validateSpecObject(nextSpec, catalog);
  const token = ++loadToken;
  await ensureSpecMeshes(validated);
  if (token !== loadToken) return;

  $('#error').hidden = true;
  playController.stopImmediately();
  partDrag.cancel();
  partBar.cancel();
  fixRunner.stop();
  fullBuilds.cancel();
  if (!keepSession) makeSession.clear();
  detailsSheet.setFixedMessage('');
  detailsSheet.clearActiveFault();
  detailsSheet.resetNotes();
  statusWire.reset();

  spec = syncLibraryMetadata(structuredClone(validated), catalog);
  circuitName = called;
  powerError = '';
  powerBusy = false;
  showCircuitName(called);
  picked = undefined;
  liveMakeToken++;
  stopLiveLayout?.();
  stopLiveLayout = undefined;
  beforeMakeSnapshot = undefined;
  appliedMakePicks = [];
  makeSheet.syncPicks([]);
  past.length = 0;
  future.length = 0;
  const dia = Math.min(3, Math.max(1, Number(spec.defaults?.wire_dia_mm) || 1));    // the harness's own floor: never under 1 mm
  spec.defaults = { ...spec.defaults, wire_dia_mm: dia };
  let arrangedFast: Built | undefined;
  if (!spec.config?.placed) {                                  // the harness arranges a new circuit once; from here on parts stay where placed
    arrangedFast = build(spec, metas, { mode: 'fast', arrange: true });
    for (const part of spec.parts) {
      part.pos = [...(arrangedFast.parts.find(candidate => candidate.id === part.id)?.pos ?? part.pos)];
    }
    spec.config = { ...spec.config, placed: true };
  }
  $<HTMLInputElement>('#dia').value = String(dia);
  const styleFallback = showStyle();
  view.setParts(spec.parts, meshes, metas);
  view.pick(undefined);
  if (arrangedFast && !precomputed) {
    last = arrangedFast;
    lastLayoutSig = layoutSignature(spec);
    lastIsFull = false;
    view.show(last, false);
  }
  update(false, false, false, styleFallback ? undefined : precomputed);
  if (styleFallback) detailsSheet.setFixedMessage(styleFallback);
  view.frame();
}

async function stepHistory(fromStack: HistoryEntry[], toStack: HistoryEntry[]) {
  const entry = fromStack.pop();
  if (!entry) return;
  const token = ++loadToken;
  liveMakeToken++;
  stopLiveLayout?.();
  stopLiveLayout = undefined;
  playController.stopImmediately();
  const prevSig = partTypeSignature(spec);
  const nextSpec = syncLibraryMetadata(JSON.parse(entry.specJson) as Spec, catalog);
  if (partTypeSignature(nextSpec) !== prevSig) {
    await ensureSpecMeshes(nextSpec);
    if (token !== loadToken) {
      fromStack.push(entry);
      return;
    }
  }
  partDrag.cancel();
  partBar.cancel();
  fixRunner.stop();
  makeSession.cancelSearch();
  toStack.push({
    specJson: JSON.stringify(spec),
    picks: entry.picks !== undefined ? appliedMakePicks.map(([t, c]) => [t, c]) : undefined,
  });
  if (toStack.length > MAX_HISTORY) toStack.shift();
  if (entry.picks !== undefined) {
    appliedMakePicks = entry.picks.map(([t, c]) => [t, c]);
    makeSheet.syncPicks(entry.picks);
  }
  spec = nextSpec;
  if (picked && !spec.parts.some(part => part.id === picked)) picked = undefined;
  $<HTMLInputElement>('#dia').value = String(spec.defaults!.wire_dia_mm);
  showStyle();
  if (partTypeSignature(spec) !== prevSig) {
    view.setParts(spec.parts, meshes, metas);
    view.pick(picked);
  }
  update(false, true);
  view.ensureInView(true);
}

function setMoreOpen(open: boolean) {
  extrasMenu.hidden = !open;
  moreButton.setAttribute('aria-expanded', String(open));
}

moreButton.onclick = event => {
  event.stopPropagation();
  setMoreOpen(Boolean(extrasMenu.hidden));
};

document.addEventListener('pointerdown', event => {
  if (!extrasMenu.hidden && !extrasMenu.contains(event.target as Node) && event.target !== moreButton) {
    setMoreOpen(false);
  }
});

addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (!extrasMenu.hidden) { setMoreOpen(false); moreButton.focus(); return; }
    if (creditsSheet.isOpen) { creditsSheet.setOpen(false); return; }
    if (lookSheet.isOpen) { lookSheet.setOpen(false); return; }
    if (makeSheet.isOpen) { makeSheet.setOpen(false); return; }
    if (detailsSheet.isOpen) { detailsSheet.setOpen(false); return; }
    if (welcomeView.isOpen) { welcomeView.setOpen(false); return; }
    if (picked) { picked = undefined; view.pick(undefined); syncControls(); syncDockHeight(); return; }
  }
  if ((event.target as HTMLElement).matches('input, select, textarea')) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    (event.shiftKey ? stepHistory(future, past) : stepHistory(past, future)).catch(fail);
  } else if (event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey) {
    turnPicked();
  }
});

addEventListener('resize', syncDockHeight);

$('#brand').onclick = event => {
  event.preventDefault();
  detailsSheet.setOpen(false);
  makeSheet.setOpen(false);
  lookSheet.setOpen(false);
  creditsSheet.setOpen(false);
  setMoreOpen(false);
  welcomeView.setOpen(true);
};

setRoom(currentRoom, false);

const fixRunner = bindFixButton({
  button: $<HTMLButtonElement>('#fix'),
  getSpec: () => spec,
  setSpec: next => { spec = next; },
  getMetas: () => metas,
  getMeshes: () => meshes,
  keep,
  onUpdate: ({ fast }) => update(fast, true, true),
  onStatusText: text => { detailsSheet.setFixedMessage(text); syncDockHeight(); },
  onFixingChange: active => detailsSheet.setFixing(active, lastStatus),
  onFinished: () => view.ensureInView(true),
});

$('#undo').onclick = () => { stepHistory(past, future).catch(fail); };
$('#redo').onclick = () => { stepHistory(future, past).catch(fail); };

$('#guide').onclick = () => {
  sessionStorage.setItem(GUIDE_SPEC_KEY, JSON.stringify(spec));
  if (lastIsFull && last) {
    sessionStorage.setItem(GUIDE_BUILT_KEY, packGuideBuilt(spec, last));
  } else {
    sessionStorage.removeItem(GUIDE_BUILT_KEY);
  }
  if (!window.open(assetUrl('guide.html'))) throw new Error('The browser blocked the guide. Allow pop-ups for this page.');
};

$<HTMLInputElement>('#dia').onchange = event => {
  const input = event.target as HTMLInputElement;
  const diameter = Math.min(3, Math.max(1, Number(input.value) || 1));
  input.value = String(diameter);
  keep(JSON.stringify(spec));
  spec.defaults!.wire_dia_mm = diameter;
  update(false, true);
};

$('#save').onclick = () => {
  const faultCount = last.faults.length;
  const risky = dangers(spec, last).length > 0;
  const stillChecking = !lastIsFull;
  const button = $('#save');
  if ((faultCount || risky || stillChecking) && !button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = risky
      ? 'Dangerous to build. Save anyway?'
      : faultCount
        ? `Save with ${faultCount} fault${faultCount > 1 ? 's' : ''}?`
        : 'Still checking faults. Save anyway?';
    setTimeout(() => { delete button.dataset.sure; button.textContent = 'Save circuit'; }, 4000);
    return;
  }
  const toSave = syncLibraryMetadata(spec, catalog);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(toSave, null, 1)], { type: 'application/json' }));
  link.download = `${APP_SLUG}-${circuitName}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  setMoreOpen(false);
};

async function handleUploadedFile(file: File) {
  $('#error').hidden = true;
  setMoreOpen(false);
  if (file.size === 0) {
    throw new Error('That file is empty. Choose a saved circuit .json file.');
  }
  if (file.size > MAX_SPEC_FILE_BYTES) {
    throw new Error(`That file is too large to be a circuit file (${(file.size / (1024 * 1024)).toFixed(1)} MB; limit is 1 MB).`);
  }
  const text = await file.text();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (isTackjointProject(raw)) {
    const imported = importTackjointProject(raw, catalog);
    if (!imported.ok) throw new Error(imported.error);
    const shown = await makeSession.start(imported.spec);
    if (shown && imported.unmappedSentence) {
      detailsSheet.setFixedMessage(`${imported.projectName}: ${imported.unmappedSentence}`);
      syncDockHeight();
    }
    return;
  }
  const parsed = parseAndValidateSpecText(text, catalog);
  await loadCircuit(parsed, file.name.replace(/\.json$/, ''));
}

$<HTMLInputElement>('#open').onchange = async event => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  try {
    welcomeView.setOpen(false);
    await handleUploadedFile(file);
  } catch (error) {
    fail(error);
  }
};

const specPicker = $<HTMLSelectElement>('#spec');
type ReadyEntry = { name: string; label?: string; faults: number; dangers: number };
const ready: ReadyEntry[] = await (await fetchChecked(assetUrl('ready/index.json'))).json();
const isClean = (circuit: ReadyEntry) => !circuit.faults && !circuit.dangers;
const readyLabel = (circuit: ReadyEntry) =>
  circuit.label ?? STILL_RECIPE_BY_SLUG[circuit.name]?.menuLabel ?? circuit.name.replace(/-3d$/, '').replaceAll('-', ' ');

let pendingHash = '';
const openCircuit = async (circuit: string, initialStyle?: string) => {
  $('#error').hidden = true;
  const token = ++loadToken;
  const data = await (await fetchChecked(assetUrl(`ready/${circuit}.json`))).json() as Spec;
  if (token !== loadToken) return;
  if (initialStyle) data.config = { ...data.config, style: initialStyle };
  await loadCircuit(data, circuit);
};

const factOrder = new Map(GALLERY_FACTS.map((fact, idx) => [fact.slug, idx]));
const orderReady = (list: ReadyEntry[]) =>
  [...list].sort((a, b) => (factOrder.get(a.name) ?? Infinity) - (factOrder.get(b.name) ?? Infinity));
const cleanReady = ready.filter(isClean);
const deskReady = orderReady(cleanReady.filter(circuit => GALLERY_FACTS_BY_SLUG[circuit.name]?.group !== 'showpieces'));
const showpieceReady = orderReady(cleanReady.filter(circuit => GALLERY_FACTS_BY_SLUG[circuit.name]?.group === 'showpieces'));
for (const [label, circuits] of [
  ['Build for your desk', deskReady],
  ['Showpieces', showpieceReady],
  ['Still being worked on', ready.filter(circuit => !isClean(circuit))],
] as const) {
  const group = Object.assign(document.createElement('optgroup'), { label });
  group.append(...circuits.map(circuit => new Option(readyLabel(circuit), circuit.name)));
  if (circuits.length) specPicker.append(group);
}

specPicker.onchange = () => {
  if (specPicker.selectedOptions[0]?.dataset.own) return;
  pendingHash = specPicker.value;
  location.hash = specPicker.value;
  openCircuit(specPicker.value).catch(fail);
};

addEventListener('hashchange', () => {
  const raw = location.hash.slice(1);
  if (raw && raw === pendingHash) {
    pendingHash = '';
    return;
  }
  pendingHash = '';
  const next = ready.some(circuit => circuit.name === raw) ? raw : ready[0].name;
  if (circuitName !== next) {
    specPicker.value = next;
    openCircuit(next).catch(fail);
  }
});

const welcomeView = new WelcomeView(
  {
    root: welcomeEl,
    makeButton: $<HTMLButtonElement>('#welcome-make'),
    moreDetails: $<HTMLDetailsElement>('#welcome-more'),
    editHeroButton: $<HTMLButtonElement>('#welcome-edit'),
    openInput: $<HTMLInputElement>('#welcome-open'),
    galleryGrid: $('#welcome-gallery'),
  },
  GALLERY_TILES.filter(tile => ready.some(r => r.name === tile.slug && isClean(r))),
  {
    onPickTile: tile => {
      pendingHash = tile.slug;
      location.hash = tile.slug;
      openCircuit(tile.slug, tile.style).then(() => {
        requestAnimationFrame(() => setRoom(tile.room, true));
      }).catch(fail);
    },
    onMakeYourOwn: () => makeSheet.openInMode('make'),
    onEditHero: () => view.ensureInView(true),
    onOpenFile: file => { handleUploadedFile(file).catch(fail); },
    onVisibilityChange: open => {
      view.setTurntable(open);
      if (open && spec?.kinetic && last?.kinetic) {
        playController.start();
      }
      requestAnimationFrame(() => view.frame());
    },
  },
);
view.onUserGrab(() => welcomeView.setOpen(false));

const fromHash = location.hash.slice(1);
const hasDirectTarget = ready.some(circuit => circuit.name === fromHash) || new URLSearchParams(location.search).has('studio');
const initialSlug = ready.some(circuit => circuit.name === fromHash)
  ? fromHash
  : ready.some(circuit => circuit.name === WELCOME_HERO.slug)
    ? WELCOME_HERO.slug
    : ready[0].name;
specPicker.value = initialSlug;
await openCircuit(specPicker.value);
if (!hasDirectTarget) {
  setRoom(WELCOME_HERO.room, false);
  welcomeView.setOpen(true);
}
$('#loading').hidden = true;
$('#top-bar').inert = false;
$('#dock').inert = false;
setTimeout(() => makeSheet.prewarm(), 200);

Object.assign(window, {
  studio: {
    times,
    metas,
    effectiveMeta(part: SpecPart) { return effectivePartMeta(part, metas); },
    play: playController,
    welcome: welcomeView,
    get spec() { return spec; },
    get last() { return last; },
    get status() { return lastStatus; },
    get checking() { return !lastIsFull; },
    get room() { return currentRoom; },
    get meshIds() { return view.partMeshIds(); },
    get basePlate() { return view.currentBasePlate(); },
    get cameraPos() { return view.camera.position.toArray(); },
    get contextLost() { return view.isContextLost(); },
    setRoom(room: string) { if (isRoomName(room)) setRoom(room, true); },
    setStyle(style: string) { if (isRouterStyle(style)) setStyle(style, true); },
    pickPart(id?: string) { picked = id; view.pick(id); syncControls(); partBar.syncPosition(); },
    screenBounds() { return view.screenBounds(); },
    setViewAngle(azimuthDeg: number, elevationDeg: number) {
      const az = (azimuthDeg * Math.PI) / 180;
      const el = (elevationDeg * Math.PI) / 180;
      const towards = view.camera.position
        .clone()
        .set(Math.cos(el) * Math.sin(az), -Math.cos(el) * Math.cos(az), Math.sin(el));
      view.frame(towards);
      view.render();
    },
    setCameraLookAt(pos: [number, number, number], target: [number, number, number]) {
      view.camera.position.set(pos[0], pos[1], pos[2]);
      view.orbit.target.set(target[0], target[1], target[2]);
      view.orbit.update();
      view.render();
    },
    frameOnlyMode(enabled: boolean) {
      frameOnly = enabled;
      for (const id of ['top-bar', 'dock', 'welcome']) {
        $(`#${id}`).style.display = enabled ? 'none' : '';
      }
      view.frame();
      view.render();
    },
  },
});
