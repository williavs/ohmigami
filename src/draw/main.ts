// Paper-to-Brass page controller: calm progressive UI where every moment shows one thing to do next
// and at most five controls, while keeping all geometry, auto-bracing, auto-balancing, and real LED filaments live.
import { ROOMS, type RoomName } from '../hud/rooms.ts';
import type { V3 } from '../types.ts';
import { assembleSculpture, type AssembledSculpture } from './assemble.ts';
import { analyzeCircuit, type CircuitAnalysis } from './circuit.ts';
import {
  DEFAULT_WIRE_DIAMETER_MM,
  FORMAT_VERSION,
  cloneDocument,
  createEmptyPiece,
  openDrawing,
  saveDrawing,
  type DrawDocument,
  type DrawPiece,
} from './format.ts';
import { createPieceHandles } from './handles.ts';
import { createPaperCanvas, type MirrorMode } from './paper.ts';
import { makePreset, type PresetKey } from './presets.ts';
import {
  applyRaisePreview,
  makeRaisePreviews,
  renderPreviewToCanvas,
  type RaisePreview,
  type RaisePreviewId,
} from './previews.ts';
import { renderPrintSheets } from './print.ts';
import { evaluateStrength, findMinimalBraces, type StrengthReport } from './strength.ts';
import { checkTurningPiece, mirrorPieceToBalance, type TurnCheck } from './turns.ts';

export type DrawStage = 'first-sight' | 'drawing' | 'pick-shape' | 'standing';
type PhoneCard = 'paper' | 'view';

const MAX_UNDO = 60;
const RAISE_ANIM_MS = 340;
const PHONE_MAX_W = 719;
const ROOM_STORAGE_KEY = 'wire-studio-room';

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const isPhone = () => window.innerWidth <= PHONE_MAX_W;
const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const errorBox = $('#error');
function showPageError(message: string) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}
function clearPageError() {
  errorBox.hidden = true;
  errorBox.textContent = '';
}

window.addEventListener('error', event => showPageError(event.message || 'Unexpected error on page.'));
window.addEventListener('unhandledrejection', event => {
  showPageError(event.reason instanceof Error ? event.reason.message : String(event.reason));
});

// --- Core state ---
let doc: DrawDocument = makePreset('rocket');
let selectedPieceId = doc.pieces[0].id;
let pickedPieceId: string | undefined; // only set when user taps a piece in 3D (shows on-piece handles)
let stage: DrawStage = 'first-sight';
let phoneCard: PhoneCard = 'paper';
let turnPickMode = false;
let currentPreviews: RaisePreview[] = [];
let openSheet: 'examples' | 'more' | undefined;
let currentRoom: RoomName = 'walnut';

const undoStack: string[] = [];
const redoStack: string[] = [];

// Cached analysis
let lastAssembled: AssembledSculpture = assembleSculpture(doc);
let lastCircuit: CircuitAnalysis = analyzeCircuit(lastAssembled.segments);
let lastStrength: StrengthReport = evaluateStrength(lastAssembled.segments);
let lastTurnChecks: TurnCheck[] = [];

// Raise animation & turning playback state
const raiseAnimations = new Map<string, { started: number; duration: number }>();
const raiseProgress = new Map<string, number>();
let playActive = false;
let lastPlayMs = 0;
const turnAngles = new Map<string, number>();
let animRaf = 0;

// Calm notice state
let noticeAction: (() => void) | undefined;

type Scene3DHandle = Awaited<ReturnType<typeof import('./scene3d.ts')['createDrawScene3D']>>;
let scene3d: Scene3DHandle | undefined;

function activePiece(): DrawPiece {
  let found = doc.pieces.find(p => p.id === selectedPieceId);
  if (!found) {
    if (!doc.pieces.length) doc.pieces.push(createEmptyPiece('piece-1', 'Piece 1'));
    found = doc.pieces[0];
    selectedPieceId = found.id;
  }
  return found;
}

function setPhoneCard(next: PhoneCard) {
  phoneCard = next;
  document.body.dataset.phoneCard = next;
  requestAnimationFrame(() => {
    paper.fit();
    handles.syncPosition();
  });
}

function setStage(next: DrawStage) {
  stage = next;
  document.body.dataset.stage = next;
  if (next !== 'first-sight') scene3d?.setTurntable(false);
  if (next !== 'pick-shape') {
    currentPreviews = [];
    $('#preview-picker').hidden = true;
  }
  if (next !== 'standing') {
    turnPickMode = false;
    pickedPieceId = undefined;
  }
  syncChrome();
}

function showNotice(text: string, options?: { fault?: boolean; actionLabel?: string; onAction?: () => void }) {
  const box = $('#notice');
  const textEl = $('#notice-text');
  const actionBtn = $<HTMLButtonElement>('#notice-action');
  textEl.textContent = text;
  box.classList.toggle('fault', Boolean(options?.fault));
  noticeAction = options?.onAction;
  if (options?.actionLabel && options.onAction) {
    actionBtn.textContent = options.actionLabel;
    actionBtn.hidden = false;
  } else {
    actionBtn.hidden = true;
  }
  box.hidden = false;
}

function clearNotice() {
  noticeAction = undefined;
  $('#notice').hidden = true;
  $('#notice-text').textContent = '';
  $('#notice-action').hidden = true;
}

$('#notice-action').onclick = () => {
  const fn = noticeAction;
  clearNotice();
  fn?.();
};

function pushUndoSnapshot(beforeJson?: string) {
  const snapshot = beforeJson ?? saveDrawing(doc);
  if (undoStack[undoStack.length - 1] !== snapshot) {
    undoStack.push(snapshot);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
  }
  redoStack.length = 0;
  syncUndoState();
}

function syncUndoState() {
  $<HTMLButtonElement>('#undo').disabled = undoStack.length === 0;
  $<HTMLButtonElement>('#more-redo').disabled = redoStack.length === 0;
}

function performUndo() {
  const prev = undoStack.pop();
  if (!prev) return;
  redoStack.push(saveDrawing(doc));
  doc = openDrawing(prev);
  if (!doc.pieces.some(p => p.id === selectedPieceId)) {
    selectedPieceId = doc.pieces[0]?.id ?? '';
  }
  if (pickedPieceId && !doc.pieces.some(p => p.id === pickedPieceId)) {
    pickedPieceId = undefined;
  }
  clearNotice();
  if (doc.pieces.every(p => p.paths.length === 0)) setStage('drawing');
  else if (stage === 'pick-shape') setStage('standing');
  refreshAll(true, true);
}

function performRedo() {
  const next = redoStack.pop();
  if (!next) return;
  undoStack.push(saveDrawing(doc));
  doc = openDrawing(next);
  clearNotice();
  refreshAll(true, true);
}

function triggerRaiseAnimation(pieceId: string) {
  if (prefersReducedMotion()) {
    raiseAnimations.delete(pieceId);
    raiseProgress.set(pieceId, 1);
    return;
  }
  raiseAnimations.set(pieceId, { started: performance.now(), duration: RAISE_ANIM_MS });
  raiseProgress.set(pieceId, 0);
  ensureAnimLoop();
}

function ensureAnimLoop() {
  if (animRaf) return;
  lastPlayMs = performance.now();
  const tick = (now: number) => {
    animRaf = 0;
    let keepGoing = false;

    for (const [pieceId, anim] of [...raiseAnimations]) {
      const t = Math.min(1, (now - anim.started) / anim.duration);
      const eased = 1 - (1 - t) ** 3;
      raiseProgress.set(pieceId, eased);
      if (t >= 1) raiseAnimations.delete(pieceId);
      else keepGoing = true;
    }

    if (playActive) {
      const dtSec = Math.min(0.05, Math.max(0, (now - lastPlayMs) / 1000));
      lastPlayMs = now;
      let anyTurning = false;
      for (const piece of doc.pieces) {
        if (!piece.turns.enabled) continue;
        anyTurning = true;
        const radPerSec = (piece.turns.rpm / 60) * Math.PI * 2;
        turnAngles.set(piece.id, ((turnAngles.get(piece.id) ?? 0) + radPerSec * dtSec) % (Math.PI * 2));
      }
      if (anyTurning) keepGoing = true;
      else playActive = false;
    }

    rebuildScene(false);
    if (keepGoing) animRaf = requestAnimationFrame(tick);
  };
  animRaf = requestAnimationFrame(tick);
}

/** Auto-checks strength and adds the fewest braces automatically when weak, reporting one calm line with Undo. */
function runAutoBraceIfWeak() {
  if (stage === 'first-sight' || stage === 'drawing' || stage === 'pick-shape') return;
  const turningIds = new Set(doc.pieces.filter(p => p.turns.enabled).map(p => p.id));
  const assembled = assembleSculpture(doc);
  const strength = evaluateStrength(assembled.segments, turningIds);
  if (strength.passed) return;

  const result = findMinimalBraces(assembled.segments, doc.wireDiameterMm, turningIds);
  if (result.added.length) {
    const beforeBrace = saveDrawing(doc);
    doc.braces = [...doc.braces, ...result.added];
    pushUndoSnapshot(beforeBrace);
    rebuildScene(true);
    const countLabel = result.added.length === 1 ? 'one brace' : `${result.added.length} braces`;
    showNotice(`This arm is weak: I added ${countLabel}.`, {
      actionLabel: 'Undo',
      onAction: () => performUndo(),
    });
  } else {
    showNotice('Too weak: lower a piece onto the wood.', { fault: true });
  }
}

/** Renders the 3 live 3D preview cards for the active piece. */
function openPreviewPicker() {
  const piece = activePiece();
  if (!piece.paths.length) return;
  currentPreviews = makeRaisePreviews(piece, doc.wireDiameterMm, paper.getMirrorAxisX());
  setStage('pick-shape');
  const picker = $('#preview-picker');
  picker.hidden = false;
  if (isPhone()) setPhoneCard('paper');

  const palette = ROOMS[currentRoom];
  const drawPalette = {
    background: palette.room,
    brass: palette.brass,
    light: '#ffb830',
    wood: palette.line,
  };
  for (const preview of currentPreviews) {
    const card = picker.querySelector<HTMLButtonElement>(`button[data-raise="${preview.id}"]`);
    const canvas = card?.querySelector<HTMLCanvasElement>('canvas');
    if (canvas) renderPreviewToCanvas(canvas, preview, drawPalette);
  }
  syncChrome();
}

function choosePreview(id: RaisePreviewId) {
  const preview = currentPreviews.find(item => item.id === id);
  if (!preview) return;
  const piece = activePiece();
  pushUndoSnapshot();
  applyRaisePreview(piece, preview);
  doc.braces = [];
  clearNotice();
  setStage('standing');
  triggerRaiseAnimation(piece.id);
  refreshAll(true, true);
  scene3d?.frame();
  if (isPhone()) setPhoneCard('view');
  runAutoBraceIfWeak();
}

// --- Paper canvas ---
let cornerBeforeJson: string | undefined;
const paper = createPaperCanvas($<HTMLCanvasElement>('#paper'), {
  getPiece: () => activePiece(),
  getWireDiameterMm: () => doc.wireDiameterMm,
  getSuggestedPathIds: () => new Set(lastCircuit.suggestedPathIds),
  isFirstSight: () => stage === 'first-sight',
  onCommitPaths(newPaths) {
    pushUndoSnapshot();
    const piece = activePiece();
    const wasEmpty = piece.paths.length === 0;
    const isLight = newPaths.some(p => p.kind === 'light');
    piece.paths.push(...newPaths);
    doc.braces = [];

    if (isLight) {
      paper.setTool('pen');
      if (stage === 'first-sight') setStage('standing');
      refreshAll(true);
      const stickLen = newPaths.find(p => p.kind === 'light')?.stickLengthMm ?? 38;
      const circuitLine = lastCircuit.extraWiresNeeded === 0
        ? 'No extra wire needed.'
        : lastCircuit.suggestedSegmentIds.length
          ? `Needs ${lastCircuit.extraWiresNeeded} plus ${lastCircuit.extraWiresNeeded === 1 ? 'wire' : 'wires'} — replace the marked line to need none.`
          : `Needs ${lastCircuit.extraWiresNeeded} plus ${lastCircuit.extraWiresNeeded === 1 ? 'wire' : 'wires'}.`;
      showNotice(`${stickLen} mm light added. ${circuitLine}`);
      return;
    }

    if (wasEmpty && (stage === 'drawing' || stage === 'first-sight')) {
      refreshAll(false, false);
      openPreviewPicker();
      return;
    }

    if (stage === 'first-sight') setStage('standing');
    refreshAll(true);
    runAutoBraceIfWeak();
  },
  onErasePath(pathId) {
    const piece = activePiece();
    const idx = piece.paths.findIndex(p => p.id === pathId);
    if (idx < 0) return;
    pushUndoSnapshot();
    piece.paths.splice(idx, 1);
    doc.braces = [];
    if (doc.pieces.every(p => p.paths.length === 0)) setStage('drawing');
    refreshAll(true);
  },
  onSetSpinAxis(axisX) {
    const piece = activePiece();
    if (piece.raise.mode !== 'spin') return;
    pushUndoSnapshot();
    piece.raise = { ...piece.raise, axisX };
    doc.braces = [];
    triggerRaiseAnimation(piece.id);
    showNotice('Spin line moved.');
    refreshAll(true);
  },
  onCornerDragStart() {
    scene3d?.setTurntable(false);
    cornerBeforeJson = saveDrawing(doc);
  },
  onCornerDragStep() {
    doc.braces = [];
    rebuildScene(false);
  },
  onCornerDragEnd(moved) {
    if (moved && cornerBeforeJson) {
      pushUndoSnapshot(cornerBeforeJson);
      if (stage === 'first-sight') setStage('standing');
      refreshAll(true);
      runAutoBraceIfWeak();
    }
    cornerBeforeJson = undefined;
  },
  onPendingChange() {
    syncChrome();
  },
  onLiveMessage(message, isError) {
    if (isError) showNotice(message, { fault: true });
  },
});

// --- On-piece 3D handles ---
const handles = createPieceHandles(
  {
    bar: $('#piece-handles'),
    sizeButton: $<HTMLButtonElement>('#handle-size'),
    turnButton: $<HTMLButtonElement>('#handle-turn'),
    flatButton: $<HTMLButtonElement>('#handle-flat'),
    liftButton: $<HTMLButtonElement>('#handle-lift'),
  },
  {
    getPickedPiece: () => (pickedPieceId ? doc.pieces.find(p => p.id === pickedPieceId) : undefined),
    isDragging3D: () => scene3d?.isDragging() ?? false,
    isPhone,
    pieceOnScreen: pieceId => scene3d?.pieceOnScreen(pieceId),
    bounds: () => {
      const pane = $('#view-pane');
      return { left: 0, right: pane.clientWidth, top: 0, bottom: pane.clientHeight };
    },
    snapshot: () => saveDrawing(doc),
    commitUndo: before => pushUndoSnapshot(before),
    onLiveChange: () => {
      doc.braces = [];
      rebuildScene(false);
    },
    onCommitChange: () => {
      doc.braces = [];
      refreshAll(true);
      runAutoBraceIfWeak();
    },
    onOpenPreviews: () => openPreviewPicker(),
  },
);

function handlePieceTurnToggle(pieceId: string) {
  const piece = doc.pieces.find(p => p.id === pieceId);
  if (!piece) return;
  const before = saveDrawing(doc);
  piece.turns.enabled = !piece.turns.enabled;
  turnPickMode = false;

  if (!piece.turns.enabled) {
    pushUndoSnapshot(before);
    if (!doc.pieces.some(p => p.turns.enabled)) {
      playActive = false;
      turnAngles.clear();
    }
    showNotice(`${piece.name} stopped turning.`);
    refreshAll(false);
    return;
  }

  // Auto-lift slightly if resting on the wood so a turning piece clears the table cleanly.
  let autoLifted = false;
  if (piece.pose.pos[2] < 4) {
    piece.pose.pos = [piece.pose.pos[0], piece.pose.pos[1], 4];
    autoLifted = true;
  }

  // Check balance automatically; if lopsided, mirror to balance and offer Undo.
  const tempAssembled = assembleSculpture(doc);
  const rp = tempAssembled.pieces.find(item => item.pieceId === piece.id);
  let autoBalanced = false;
  if (rp) {
    const check = checkTurningPiece(rp, tempAssembled.segments);
    if (check.needsMirror) {
      piece.paths = mirrorPieceToBalance(piece).paths;
      autoBalanced = true;
    }
  }

  pushUndoSnapshot(before);
  playActive = true;
  ensureAnimLoop();
  refreshAll(false, autoBalanced);

  const afterCheck = lastTurnChecks.find(c => c.pieceId === piece.id);
  if (afterCheck && afterCheck.hits.length > 0) {
    const hitsWood = afterCheck.hits.some(h => h.segmentId === '__wood__');
    showNotice(hitsWood ? 'Hits the wood — lift it higher.' : 'Hits a wire — drag it clear.', { fault: true });
  } else if (autoBalanced) {
    showNotice(`${piece.name} was lopsided: I mirrored it to balance.`, {
      actionLabel: 'Undo',
      onAction: () => performUndo(),
    });
  } else {
    const liftNote = autoLifted ? ' Lifted to clear the wood.' : '';
    showNotice(`${piece.name} is turning.${liftNote}`, {
      actionLabel: 'Pause',
      onAction: () => {
        playActive = false;
        turnAngles.clear();
        rebuildScene(false);
        syncMoreSheet();
      },
    });
  }
}

function rebuildScene(glide: boolean) {
  const turningIds = new Set(doc.pieces.filter(p => p.turns.enabled).map(p => p.id));
  lastAssembled = assembleSculpture(doc, {
    raiseProgressByPiece: raiseProgress,
    turnAngleByPiece: turnAngles,
  });
  lastCircuit = analyzeCircuit(lastAssembled.segments);
  lastStrength = evaluateStrength(lastAssembled.segments, turningIds);
  lastTurnChecks = lastAssembled.pieces
    .filter(rp => turningIds.has(rp.pieceId))
    .map(rp => checkTurningPiece(rp, lastAssembled.segments));

  scene3d?.renderSculpture(
    lastAssembled,
    lastCircuit,
    lastStrength,
    lastTurnChecks,
    pickedPieceId,
    glide && !playActive && raiseAnimations.size === 0,
  );
  paper.render();
  handles.syncPosition();
}

function syncChrome() {
  const tool = paper.getTool();
  const hasPending = paper.pendingPointCount() >= 2;

  // Single calm sentence describing the ONE thing to do next
  let prompt = 'Drag a corner of the drawing.';
  if (stage === 'first-sight') {
    prompt = 'Drag a corner of the drawing.';
  } else if (stage === 'drawing') {
    prompt = paper.hasPendingPoints()
      ? 'Tap the next corner, or tap Done.'
      : 'Draw one side of your shape.';
  } else if (stage === 'pick-shape') {
    prompt = 'Tap one to stand it up.';
  } else if (tool === 'light') {
    prompt = 'Draw a line on the paper for a light.';
  } else if (turnPickMode) {
    prompt = 'Tap a piece in 3D to make it turn.';
  } else if (tool === 'eraser') {
    prompt = 'Tap a line on the paper to erase it.';
  } else if (tool === 'axis') {
    prompt = 'Tap the paper to place the spin line.';
  } else if (paper.hasPendingPoints()) {
    prompt = 'Tap the next corner, or tap Done.';
  } else if (pickedPieceId) {
    prompt = 'Drag a handle, or tap Done.';
  } else {
    prompt = 'Tap the brass to shape it, or draw more.';
  }
  $('#prompt-text').textContent = prompt;

  const isFirst = stage === 'first-sight';
  const isStanding = stage === 'standing';
  const handlesOpen = Boolean(pickedPieceId && isStanding && !turnPickMode && tool === 'pen' && !hasPending);
  const showDone = hasPending || tool === 'eraser' || handlesOpen;

  document.body.dataset.handlesOpen = String(handlesOpen);
  $('#start-own').hidden = !isFirst;
  $('#other-examples').hidden = !isFirst;
  $('#add-light').hidden = !isStanding || handlesOpen;
  $('#make-turn').hidden = !isStanding || handlesOpen;
  $('#add-piece').hidden = !isStanding || showDone;
  $('#points-done').hidden = !showDone;
  $('#undo').hidden = isFirst || handlesOpen;
  $('#more-btn').hidden = handlesOpen;

  $('#add-light').setAttribute('aria-pressed', String(tool === 'light'));
  $('#make-turn').setAttribute('aria-pressed', String(turnPickMode));
  syncUndoState();
  syncMoreSheet();
}

function syncMoreSheet() {
  const piece = activePiece();
  const tabsWrap = $('#more-piece-tabs');
  tabsWrap.innerHTML = '';
  for (const item of doc.pieces) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = item.name;
    btn.classList.toggle('active', item.id === selectedPieceId);
    btn.onclick = () => {
      selectedPieceId = item.id;
      pickedPieceId = item.id;
      closeSheets();
      refreshAll(false, true);
    };
    tabsWrap.appendChild(btn);
  }
  $('#more-remove-piece').hidden = doc.pieces.length <= 1;
  $<HTMLButtonElement>('#more-change-shape').disabled = piece.paths.length === 0;

  const mode = paper.getMirrorMode();
  const mirrorLabel = mode === 'auto' ? 'Mirror: Auto' : mode === 'on' ? 'Mirror: On' : 'Mirror: Off';
  $('#more-mirror').textContent = mirrorLabel;
  $('#more-mirror').setAttribute('aria-pressed', String(mode === 'on'));
  $('#more-eraser').setAttribute('aria-pressed', String(paper.getTool() === 'eraser'));
  $('#more-axis').hidden = piece.raise.mode !== 'spin';

  const anyTurning = doc.pieces.some(p => p.turns.enabled);
  const playBtn = $('#more-play');
  playBtn.hidden = !anyTurning;
  playBtn.textContent = playActive ? 'Pause turning' : 'Play turning';

  for (const btn of document.querySelectorAll<HTMLButtonElement>('#more-rooms button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.roomChoice === currentRoom));
  }
}

function refreshAll(glide = true, refitPaper = false) {
  syncChrome();
  rebuildScene(glide);
  if (refitPaper) paper.fit();
}

// --- Sheets ---
function openDialog(which: 'examples' | 'more') {
  openSheet = which;
  $('#sheet-backdrop').hidden = false;
  $('#examples-sheet').hidden = which !== 'examples';
  $('#more-sheet').hidden = which !== 'more';
  $('#more-btn').setAttribute('aria-expanded', String(which === 'more'));
  if (which === 'more') syncMoreSheet();
}

function closeSheets() {
  openSheet = undefined;
  $('#sheet-backdrop').hidden = true;
  $('#examples-sheet').hidden = true;
  $('#more-sheet').hidden = true;
  $('#more-btn').setAttribute('aria-expanded', 'false');
}

function loadDocument(next: DrawDocument, nextStage: DrawStage, animateRaise = false) {
  clearPageError();
  clearNotice();
  closeSheets();
  playActive = false;
  turnAngles.clear();
  raiseAnimations.clear();
  raiseProgress.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  turnPickMode = false;
  pickedPieceId = undefined;
  paper.setTool('pen');

  doc = cloneDocument(next);
  if (!doc.pieces.length) doc.pieces.push(createEmptyPiece('piece-1', 'Piece 1'));
  selectedPieceId = doc.pieces[0].id;
  setStage(nextStage);
  if (animateRaise && doc.pieces[0].paths.length) triggerRaiseAnimation(selectedPieceId);
  refreshAll(false, true);
  scene3d?.frame();
  scene3d?.setTurntable(nextStage === 'first-sight');

  // If the opened example has a turning piece (e.g. Airplane propeller), turn it smoothly right away.
  if (nextStage === 'standing' && doc.pieces.some(p => p.turns.enabled)) {
    playActive = true;
    ensureAnimLoop();
  }
}

function startBlank() {
  loadDocument(
    {
      version: FORMAT_VERSION,
      name: 'My sculpture',
      wireDiameterMm: DEFAULT_WIRE_DIAMETER_MM,
      pieces: [createEmptyPiece('piece-1', 'Piece 1')],
      braces: [],
    },
    'drawing',
    false,
  );
  if (isPhone()) setPhoneCard('paper');
}

function applyRoom(room: RoomName) {
  currentRoom = room;
  document.documentElement.dataset.room = room;
  try { localStorage.setItem(ROOM_STORAGE_KEY, room); } catch {}
  scene3d?.surround(room);
  syncMoreSheet();
  if (stage === 'pick-shape' && currentPreviews.length) openPreviewPicker();
}

// Restore saved wood/room if valid
try {
  const savedRoom = localStorage.getItem(ROOM_STORAGE_KEY) as RoomName | null;
  if (savedRoom && savedRoom in ROOMS) {
    currentRoom = savedRoom;
    document.documentElement.dataset.room = savedRoom;
  }
} catch {}

// --- Wire up controls ---
$('#start-own').onclick = () => startBlank();
$('#other-examples').onclick = () => openDialog('examples');
$('#more-btn').onclick = () => (openSheet === 'more' ? closeSheets() : openDialog('more'));
$('#examples-close').onclick = closeSheets;
$('#more-close').onclick = closeSheets;
$('#sheet-backdrop').onclick = closeSheets;

for (const btn of document.querySelectorAll<HTMLButtonElement>('button[data-example]')) {
  btn.onclick = () => {
    const key = btn.dataset.example!;
    if (key === 'blank') {
      startBlank();
    } else {
      loadDocument(makePreset(key as PresetKey), 'standing', true);
    }
  };
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('#preview-picker button[data-raise]')) {
  btn.onclick = () => choosePreview(btn.dataset.raise as RaisePreviewId);
}

$('#add-light').onclick = () => {
  turnPickMode = false;
  const next = paper.getTool() === 'light' ? 'pen' : 'light';
  paper.setTool(next);
  if (next === 'light' && isPhone()) setPhoneCard('paper');
  syncChrome();
};

$('#make-turn').onclick = () => {
  paper.setTool('pen');
  turnPickMode = !turnPickMode;
  if (turnPickMode) {
    pickedPieceId = undefined;
    if (isPhone()) setPhoneCard('view');
  }
  syncChrome();
  handles.syncPosition();
};

$('#add-piece').onclick = () => {
  pushUndoSnapshot();
  const num = doc.pieces.length + 1;
  const piece = createEmptyPiece(`piece-${Date.now().toString(36)}-${num}`, `Piece ${num}`);
  piece.pose.pos = [num * 22 - 22, 0, 0];
  doc.pieces.push(piece);
  selectedPieceId = piece.id;
  pickedPieceId = undefined;
  paper.setTool('pen');
  clearNotice();
  setStage('drawing');
  if (isPhone()) setPhoneCard('paper');
  refreshAll(false, true);
};

$('#points-done').onclick = () => {
  if (paper.getTool() === 'eraser') {
    paper.setTool('pen');
    syncChrome();
    return;
  }
  if (paper.hasPendingPoints()) {
    paper.finishPendingPoints(false);
    syncChrome();
    return;
  }
  if (pickedPieceId) {
    pickedPieceId = undefined;
    handles.syncPosition();
    syncChrome();
    rebuildScene(false);
  }
};

$('#undo').onclick = performUndo;
$('#more-redo').onclick = () => {
  closeSheets();
  performRedo();
};

$('#more-change-shape').onclick = () => {
  closeSheets();
  openPreviewPicker();
};

$('#more-remove-piece').onclick = () => {
  if (doc.pieces.length <= 1) return;
  pushUndoSnapshot();
  doc.pieces = doc.pieces.filter(p => p.id !== selectedPieceId);
  selectedPieceId = doc.pieces[0].id;
  pickedPieceId = undefined;
  doc.braces = [];
  closeSheets();
  refreshAll(true, true);
};

$('#more-mirror').onclick = () => {
  const order: MirrorMode[] = ['auto', 'on', 'off'];
  const next = order[(order.indexOf(paper.getMirrorMode()) + 1) % order.length];
  paper.setMirrorMode(next);
  syncMoreSheet();
};

$('#more-eraser').onclick = () => {
  const next = paper.getTool() === 'eraser' ? 'pen' : 'eraser';
  paper.setTool(next);
  closeSheets();
  if (next === 'eraser' && isPhone()) setPhoneCard('paper');
  syncChrome();
};

$('#more-axis').onclick = () => {
  paper.setTool('axis');
  closeSheets();
  if (isPhone()) setPhoneCard('paper');
  syncChrome();
};

$('#more-play').onclick = () => {
  playActive = !playActive;
  closeSheets();
  if (playActive) ensureAnimLoop();
  else {
    turnAngles.clear();
    rebuildScene(false);
  }
  syncMoreSheet();
};

for (const btn of document.querySelectorAll<HTMLButtonElement>('#more-rooms button')) {
  btn.onclick = () => applyRoom(btn.dataset.roomChoice as RoomName);
}

$('#save-file').onclick = () => {
  const json = saveDrawing(doc);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'drawing'}.wire-draw.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  closeSheets();
  showNotice('Drawing saved.');
};

$<HTMLInputElement>('#open-file').onchange = async event => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const opened = openDrawing(await file.text());
    loadDocument(opened, opened.pieces.some(p => p.paths.length > 0) ? 'standing' : 'drawing', false);
    showNotice(`Opened ${opened.name}.`);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : 'Could not open file.', { fault: true });
  }
};

$('#print-sheets-btn').onclick = () => {
  closeSheets();
  renderPrintSheets($('#print-sheets'), doc);
  window.print();
};

// Phone live thumbnail switches
$('#phone-to-view').onclick = () => setPhoneCard('view');
$('#phone-to-paper').onclick = () => setPhoneCard('paper');

window.addEventListener('resize', () => handles.syncPosition());

window.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) performRedo();
    else performUndo();
  } else if (event.key === 'Enter' && paper.hasPendingPoints()) {
    paper.finishPendingPoints(false);
    syncChrome();
  } else if (event.key === 'Escape') {
    if (openSheet) closeSheets();
    else if (paper.hasPendingPoints()) paper.cancelPendingPoints();
    else if (turnPickMode) {
      turnPickMode = false;
      syncChrome();
    } else if (paper.getTool() !== 'pen') {
      paper.setTool('pen');
      syncChrome();
    } else if (pickedPieceId) {
      pickedPieceId = undefined;
      handles.syncPosition();
      rebuildScene(false);
    }
  }
});

// --- Boot 3D view ---
let dragBeforeJson: string | undefined;
async function boot3D() {
  try {
    const mod = await import('./scene3d.ts');
    scene3d = await mod.createDrawScene3D({
      getDocument: () => doc,
      onTapPiece(pieceId) {
        scene3d?.setTurntable(false);
        if (stage === 'first-sight') setStage('standing');
        selectedPieceId = pieceId;
        if (turnPickMode) {
          handlePieceTurnToggle(pieceId);
          return;
        }
        pickedPieceId = pieceId;
        refreshAll(false, true);
      },
      onTapBackground() {
        if (pickedPieceId) {
          pickedPieceId = undefined;
          handles.syncPosition();
          rebuildScene(false);
        }
      },
      onDragStart() {
        scene3d?.setTurntable(false);
        dragBeforeJson = saveDrawing(doc);
        handles.syncPosition();
      },
      onDragStep() {
        doc.braces = [];
        rebuildScene(false);
      },
      onDragDrop(moved) {
        if (moved && dragBeforeJson) {
          pushUndoSnapshot(dragBeforeJson);
          if (stage === 'first-sight') setStage('standing');
          refreshAll(true);
          runAutoBraceIfWeak();
        }
        dragBeforeJson = undefined;
        handles.syncPosition();
      },
      onCameraChange: () => handles.syncPosition(),
    });
    scene3d.surround(currentRoom);
    rebuildScene(false);
    scene3d.frame();
    scene3d.setTurntable(stage === 'first-sight');
    await scene3d.assetsReady;
    rebuildScene(false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showPageError(`3D view could not start (is WebGL turned off?): ${msg}. You can still draw on the paper.`);
  }
}

refreshAll(false, true);
void boot3D();

// Expose deterministic handle for automated verification, hammer deeds, and clip recording.
(window as unknown as { drawStudio: unknown }).drawStudio = {
  get doc() { return doc; },
  get stage() { return stage; },
  get phoneCard() { return phoneCard; },
  get selectedPieceId() { return selectedPieceId; },
  get pickedPieceId() { return pickedPieceId; },
  get assembled() { return lastAssembled; },
  get circuit() { return lastCircuit; },
  get strength() { return lastStrength; },
  get turnChecks() { return lastTurnChecks; },
  get previews() { return currentPreviews; },
  get playActive() { return playActive; },
  get loadedFilamentLengths() { return scene3d?.loadedFilamentLengths ?? []; },
  get contextLost() { return scene3d?.isContextLost() ?? false; },
  get cameraPos(): V3 { return scene3d?.cameraPos() ?? [0, 0, 0]; },
  paper,
  setPhoneCard,
  pickPiece(pieceId: string | undefined) {
    if (pieceId) {
      scene3d?.setTurntable(false);
      if (stage === 'first-sight') setStage('standing');
      selectedPieceId = pieceId;
      if (turnPickMode) {
        handlePieceTurnToggle(pieceId);
        return;
      }
    }
    pickedPieceId = pieceId;
    refreshAll(false, true);
  },
  loadPreset(key: PresetKey, animate = false, asFirstSight = false) {
    loadDocument(makePreset(key), asFirstSight ? 'first-sight' : 'standing', animate);
  },
  loadBlank() {
    startBlank();
  },
  choosePreview,
  setRaiseProgress(pieceId: string, value: number) {
    raiseAnimations.delete(pieceId);
    raiseProgress.set(pieceId, Math.max(0, Math.min(1, value)));
    rebuildScene(false);
  },
  setViewAngle(az: number, el: number) {
    scene3d?.setTurntable(false);
    scene3d?.setViewAngle(az, el);
    handles.syncPosition();
  },
  frame() {
    scene3d?.frame();
    handles.syncPosition();
  },
  stepPlaySeconds(dtSec: number) {
    for (const piece of doc.pieces) {
      if (!piece.turns.enabled) continue;
      const radPerSec = (piece.turns.rpm / 60) * Math.PI * 2;
      turnAngles.set(piece.id, ((turnAngles.get(piece.id) ?? 0) + radPerSec * dtSec) % (Math.PI * 2));
    }
    rebuildScene(false);
  },
  renderPrint() {
    renderPrintSheets($('#print-sheets'), doc);
    return $('#print-sheets').querySelectorAll('.print-sheet').length;
  },
};
