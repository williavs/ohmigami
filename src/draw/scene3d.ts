// 3D brass view for Paper-to-Brass: reuses src/view.ts (wood, brass, glide, bloom, turntable)
// and src/hud/drag.ts (ground-plane drag), and renders real STEP LED COB filament sticks from public/draw/.
import * as THREE from 'three';
import { assetUrl } from '../asset-url.ts';
import { createPartDrag } from '../hud/drag.ts';
import type { RoomName } from '../hud/rooms.ts';
import { createMeshLoader, loadCatalog, type PartsCatalog } from '../parts-library.ts';
import type { V3 } from '../types.ts';
import * as view from '../view.ts';
import type { AssembledSculpture } from './assemble.ts';
import type { CircuitAnalysis } from './circuit.ts';
import { nearestLightStickLengthMm, type DrawDocument, type LightStickLengthMm } from './format.ts';
import type { Segment3D } from './raise.ts';
import type { StrengthReport } from './strength.ts';
import type { TurnCheck } from './turns.ts';

const SUGGESTED_WIRE_COLOR = 0xf29f24;
const SELECTED_BRASS_COLOR = 0xf0be54;
const LIGHT_EMISSIVE_COLOR = 0xffb830;

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, value) => (value / 255) ** 2.2);

const filamentCoatingMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  flatShading: true,
  emissive: LIGHT_EMISSIVE_COLOR,
  emissiveIntensity: 1.85,
  roughness: 0.28,
  metalness: 0.06,
});
const filamentMetalMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  flatShading: true,
  roughness: 0.3,
  metalness: 0.72,
});
const filamentBadMat = new THREE.MeshStandardMaterial({
  color: view.BAD,
  emissive: view.BAD,
  emissiveIntensity: 1.4,
  roughness: 0.35,
  metalness: 0.08,
});

const X_AXIS = new THREE.Vector3(1, 0, 0);
const TMP_A = new THREE.Vector3();
const TMP_B = new THREE.Vector3();
const TMP_DIR = new THREE.Vector3();
const TMP_MID = new THREE.Vector3();
const TMP_Q = new THREE.Quaternion();
const TMP_V = new THREE.Vector3();

type FilamentManifestEntry = {
  name: string;
  lengthMm: LightStickLengthMm;
  meshFile: string;
  verts: number;
  tris: number;
  box: [number, number, number, number, number, number];
};

type FilamentManifest = {
  lengths: FilamentManifestEntry[];
};

export type SceneCallbacks = {
  getDocument: () => DrawDocument;
  onTapPiece: (pieceId: string) => void;
  onTapBackground: () => void;
  onDragStart: () => void;
  onDragStep: () => void;
  onDragDrop: (moved: boolean) => void;
  onCameraChange?: () => void;
};

/** Minimum distance from a world ray to a 3D line segment, plus the point on the segment. */
function rayToSegmentDistance(ray: THREE.Ray, a: V3, b: V3): { dist: number; point: V3 } {
  TMP_A.set(a[0], a[1], a[2]);
  TMP_B.set(b[0], b[1], b[2]);
  const ptOnSeg = new THREE.Vector3();
  const ptOnRay = new THREE.Vector3();
  const distSq = ray.distanceSqToSegment(TMP_A, TMP_B, ptOnRay, ptOnSeg);
  return { dist: Math.sqrt(distSq), point: [ptOnSeg.x, ptOnSeg.y, ptOnSeg.z] };
}

/** Splits real STEP binary mesh into glowing phosphor coating group (0) and silver tab/substrate group (1). */
function buildFilamentGeometry(buffer: ArrayBuffer, verts: number, tris: number): THREE.BufferGeometry {
  const pos = new Float32Array(buffer, 0, verts * 3);
  const idx = new Uint32Array(buffer, verts * 12, tris * 3);
  const rgbBytes = new Uint8Array(buffer, verts * 12 + tris * 12, verts * 3);
  const rgb = new Float32Array(rgbBytes.length);
  for (let i = 0; i < rgbBytes.length; i++) rgb[i] = SRGB_TO_LINEAR[rgbBytes[i]];

  const coatingIdx: number[] = [];
  const metalIdx: number[] = [];
  for (let t = 0; t < tris; t++) {
    const i0 = idx[t * 3];
    const i1 = idx[t * 3 + 1];
    const i2 = idx[t * 3 + 2];
    const r = rgbBytes[i0 * 3];
    const g = rgbBytes[i0 * 3 + 1];
    const b = rgbBytes[i0 * 3 + 2];
    // Golden phosphor coating faces in the real STEP XCAF colours are (242, 199, 38).
    if (r > 200 && g > 155 && b < 95) coatingIdx.push(i0, i1, i2);
    else metalIdx.push(i0, i1, i2);
  }

  const ordered = new Uint32Array(coatingIdx.length + metalIdx.length);
  ordered.set(coatingIdx, 0);
  ordered.set(metalIdx, coatingIdx.length);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  geo.setIndex(new THREE.BufferAttribute(ordered, 1));
  geo.addGroup(0, coatingIdx.length, 0);
  geo.addGroup(coatingIdx.length, metalIdx.length, 1);
  return geo;
}

export async function createDrawScene3D(callbacks: SceneCallbacks) {
  let catalog: PartsCatalog | undefined;
  let meshLoader: ReturnType<typeof createMeshLoader> | undefined;
  let resistorLoaded = false;
  let lastResistorCount = -1;
  let latestAssembled: AssembledSculpture | undefined;
  const filamentGeos = new Map<LightStickLengthMm, THREE.BufferGeometry>();

  const fetchChecked = async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res;
  };

  async function loadRealAssets() {
    const [resistorJob, filamentsJob] = await Promise.allSettled([
      (async () => {
        catalog = await loadCatalog(fetchChecked);
        meshLoader = createMeshLoader(catalog, fetchChecked);
        await meshLoader.ensureMeshes(['resistor']);
        resistorLoaded = Boolean(meshLoader.meshes['resistor']);
      })(),
      (async () => {
        const manifest = (await (await fetchChecked(assetUrl('draw/led_filament.json'))).json()) as FilamentManifest;
        await Promise.all(
          manifest.lengths.map(async entry => {
            const buf = await (await fetchChecked(assetUrl(`draw/${entry.meshFile}`))).arrayBuffer();
            filamentGeos.set(entry.lengthMm, buildFilamentGeometry(buf, entry.verts, entry.tris));
          }),
        );
      })(),
    ]);
    if (resistorJob.status === 'rejected') resistorLoaded = false;
    if (filamentsJob.status === 'rejected') {
      throw new Error(`Could not load real LED filament models: ${String(filamentsJob.reason)}`);
    }
  }

  const assetsReady = loadRealAssets();

  // Hit-test pieces by raycasting against each piece's 3D wire segments.
  function hitPiece(event: PointerEvent): { id: string; x: number; y: number; z: number } | undefined {
    if (!latestAssembled) return undefined;
    const ray = view.rayAt(event);
    const camDist = view.camera.position.distanceTo(view.orbit.target);
    const pickRadius = Math.max(4.0, Math.min(10.0, camDist * 0.024));
    let best: { id: string; x: number; y: number; z: number; dist: number } | undefined;
    for (const seg of latestAssembled.segments) {
      if (seg.pieceId.startsWith('__')) continue;
      const { dist, point } = rayToSegmentDistance(ray, seg.a, seg.b);
      if (dist <= pickRadius && (!best || dist < best.dist)) {
        best = { id: seg.pieceId, x: point[0], y: point[1], z: point[2], dist };
      }
    }
    return best ? { id: best.id, x: best.x, y: best.y, z: best.z } : undefined;
  }

  // Track short clicks on empty background so tapping empty space dismisses on-piece handles.
  let bgDown: [number, number] | undefined;
  view.canvas.addEventListener('pointerdown', event => {
    if (event.button === 0 && !hitPiece(event)) {
      bgDown = [event.clientX, event.clientY];
    } else {
      bgDown = undefined;
    }
  });
  view.canvas.addEventListener('pointerup', event => {
    if (!bgDown) return;
    const dist = Math.hypot(event.clientX - bgDown[0], event.clientY - bgDown[1]);
    bgDown = undefined;
    if (dist < 6) callbacks.onTapBackground();
  });

  if (callbacks.onCameraChange) {
    view.orbit.addEventListener('change', callbacks.onCameraChange);
  }

  const dragger = createPartDrag({
    canvas: view.canvas,
    setOrbitEnabled: enabled => { view.orbit.enabled = enabled; },
    hit: hitPiece,
    onPlane: view.onPlane,
    getSpec: () => ({
      parts: callbacks.getDocument().pieces.map(piece => ({
        id: piece.id,
        get pos() { return piece.pose.pos; },
        set pos(next: V3) { piece.pose.pos = next; },
      })),
    }),
    onPick: pieceId => {
      if (pieceId) callbacks.onTapPiece(pieceId);
    },
    onDragStart: () => callbacks.onDragStart(),
    onDragStep: () => callbacks.onDragStep(),
    onDrop: moved => callbacks.onDragDrop(moved),
    redraw: () => view.draw(),
  });

  function syncLightStickMeshes(lightSegments: readonly Segment3D[], badIds: ReadonlySet<string>) {
    view.customGroup.clear();
    const glowLights: { pos: V3; color: number; intensity: number }[] = [];

    for (const seg of lightSegments) {
      TMP_A.set(seg.a[0], seg.a[1], seg.a[2]);
      TMP_B.set(seg.b[0], seg.b[1], seg.b[2]);
      TMP_DIR.subVectors(TMP_B, TMP_A);
      const length = TMP_DIR.length();
      if (length < 1) continue;
      TMP_DIR.divideScalar(length);
      TMP_MID.addVectors(TMP_A, TMP_B).multiplyScalar(0.5);

      const stickKey = seg.stickLengthMm ?? nearestLightStickLengthMm(length);
      const geo = filamentGeos.get(stickKey);
      const isBad = badIds.has(seg.id);

      if (geo) {
        // Real STEP LED filament model: length along +X, origin at centre.
        if (Math.abs(TMP_DIR.x + 1) < 1e-4 && Math.abs(TMP_DIR.y) < 1e-4 && Math.abs(TMP_DIR.z) < 1e-4) {
          TMP_Q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
        } else {
          TMP_Q.setFromUnitVectors(X_AXIS, TMP_DIR);
        }
        const mesh = new THREE.Mesh(
          geo,
          isBad ? filamentBadMat : [filamentCoatingMat, filamentMetalMat],
        );
        mesh.position.copy(TMP_MID);
        mesh.quaternion.copy(TMP_Q);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        view.customGroup.add(mesh);
      }

      glowLights.push({
        pos: [TMP_MID.x, TMP_MID.y, TMP_MID.z],
        color: isBad ? view.BAD : LIGHT_EMISSIVE_COLOR,
        intensity: 440,
      });
    }

    view.setBloom(lightSegments.length > 0);
    view.setGlowLights(glowLights);
  }

  function renderSculpture(
    assembled: AssembledSculpture,
    circuit: CircuitAnalysis,
    strength: StrengthReport,
    turnChecks: readonly TurnCheck[],
    selectedPieceId: string | undefined,
    glide: boolean,
  ) {
    latestAssembled = assembled;

    const badSegmentIds = new Set<string>(strength.weakSegmentIds);
    const faultSpots: V3[] = [];
    for (const tc of turnChecks) {
      for (const id of tc.hitSegmentIds) badSegmentIds.add(id);
      for (const hit of tc.hits) faultSpots.push(hit.at);
    }
    const suggestedIds = new Set(circuit.suggestedSegmentIds);

    const lightSegments: Segment3D[] = [];
    const sceneWires: (view.SceneWire & { key: string })[] = [];

    for (const seg of assembled.segments) {
      if (seg.kind === 'light') {
        lightSegments.push(seg);
        continue;
      }
      const isBad = badSegmentIds.has(seg.id);
      const polarity = circuit.polarityBySegmentId.get(seg.id) ?? 'brass';
      let color = view.BRASS;
      if (polarity === 'pwr') color = view.PWR;
      else if (polarity === 'gnd') color = view.GND;
      else if (suggestedIds.has(seg.id)) color = SUGGESTED_WIRE_COLOR;
      else if (seg.pieceId === selectedPieceId && assembled.pieces.length > 1) color = SELECTED_BRASS_COLOR;

      sceneWires.push({
        key: seg.id,
        pts: [seg.a, seg.b],
        r: seg.dia * 0.5,
        color,
        blobs: [],
        bad: isBad,
      });
    }

    if (sceneWires.length && assembled.joints.length) {
      sceneWires[0].blobs = assembled.joints;
    }

    if (resistorLoaded && meshLoader) {
      if (assembled.resistors.length !== lastResistorCount) {
        view.setParts(
          assembled.resistors.map(r => ({ id: r.id, type: 'resistor' })),
          meshLoader.meshes,
        );
        lastResistorCount = assembled.resistors.length;
      }
    }

    syncLightStickMeshes(lightSegments, badSegmentIds);
    view.showWires(
      sceneWires,
      faultSpots,
      assembled.resistors.map(r => ({ id: r.id, pos: r.pos, rot: r.rot })),
      glide,
    );
  }

  /** Projects a piece's 3D bounding box to canvas-local pixels for floating on-piece handles. */
  function pieceOnScreen(pieceId: string): { x: number; y: number; mm: number } | undefined {
    const piece = latestAssembled?.pieces.find(p => p.pieceId === pieceId);
    if (!piece || !piece.segments.length) return undefined;
    const w = view.canvas.clientWidth;
    const h = view.canvas.clientHeight;
    if (!w || !h) return undefined;
    view.camera.updateMatrixWorld();
    const [xMin, xMax, yMin, yMax, zMin, zMax] = piece.box;
    let x0 = Infinity, x1 = -Infinity, top = Infinity;
    for (let i = 0; i < 8; i++) {
      TMP_V.set(i & 1 ? xMax : xMin, i & 2 ? yMax : yMin, i & 4 ? zMax : zMin).project(view.camera);
      const sx = ((TMP_V.x + 1) * 0.5) * w;
      const sy = ((1 - TMP_V.y) * 0.5) * h;
      if (sx < x0) x0 = sx;
      if (sx > x1) x1 = sx;
      if (sy < top) top = sy;
    }
    const center = TMP_V.set(piece.center[0], piece.center[1], piece.center[2]);
    const mm = (2 * view.camera.position.distanceTo(center) * Math.tan(THREE.MathUtils.degToRad(view.camera.fov / 2))) / h;
    return { x: (x0 + x1) * 0.5, y: top, mm: Number.isFinite(mm) && mm > 0 ? mm : 0.25 };
  }

  return {
    assetsReady,
    get loadedFilamentLengths(): LightStickLengthMm[] {
      return [...filamentGeos.keys()].sort((a, b) => a - b);
    },
    renderSculpture,
    pieceOnScreen,
    setTurntable: (active: boolean) => view.setTurntable(active),
    onUserGrab: (handler: () => void) => view.onUserGrab(handler),
    frame: () => view.frame(),
    surround: (room: RoomName) => view.surround(room),
    setViewAngle(azimuthDeg: number, elevationDeg: number) {
      const target = view.orbit.target.clone();
      const dist = Math.max(80, view.camera.position.distanceTo(target));
      const az = THREE.MathUtils.degToRad(azimuthDeg);
      const el = THREE.MathUtils.degToRad(elevationDeg);
      view.camera.position.set(
        target.x + dist * Math.cos(el) * Math.sin(az),
        target.y - dist * Math.cos(el) * Math.cos(az),
        target.z + dist * Math.sin(el),
      );
      view.orbit.update();
      view.draw();
    },
    isDragging: () => dragger.isDragging(),
    isContextLost: () => view.isContextLost(),
    cameraPos: () => view.camera.position.toArray() as V3,
  };
}
