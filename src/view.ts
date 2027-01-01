// The scene: parts as meshes, wires as instanced cylinders and balls that glide from the old route to the new. Drawn only when something changed.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Surroundings, type SurroundingsName } from './surroundings.ts';
import { between, distance, mix, thinned } from './glide.ts';
import {
  computeBuiltWoodPlate,
  extendFootPointIntoWood,
  FOOT_HOLE_DEPTH_MM,
  FOOT_HOLE_DIAMETER_MM,
  isFlatOnWoodSegment,
  isWoodFootEnd,
  type WoodPlateFootprint,
} from './kinetic/base-plate.ts';
import type { ClosedCircuitState, KineticPose, KineticWireMaterial, MountedMovingLed, MountedMovingPart } from './kinetic/index.ts';
import { rotPt } from './engine/math.ts';
import { canTakeHeaderPins, mergeBoardWithHeaderMeshes } from './shelf/headers.ts';
import type { Built, Fault, PartMesh, Parts, V3 } from './types.ts';
import { isLampType, isPixelMatrix } from './hud/still-supply.ts';
import { frameColours, wireColour, type WireColour } from './wire-colour.ts';

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const FLOOR = -12, GLIDE = 140;                              // mm, the harness's floor; ms from one route to the next
const JOINT = 1.5;                                          // solder blob against wire radius, as in the harness
export const BRASS = 0xd9a441, PLUS_BRASS = 0xe29560, GROUND_BRASS = 0xb08c4e, GND = 0x0e0e10, PWR = 0xb3171a, BELT = 0x1c1d22, SOFT = 0xc97a36, BAD = 0xff2a12, AMBER = 0xf59e0b;

const WIRE_COLOURS: Record<WireColour, number> = { red: PWR, black: GND, brass: BRASS, orange: SOFT, 'red brass': PLUS_BRASS, 'black brass': GROUND_BRASS };
const BARE_BRASS = new Set([BRASS, PLUS_BRASS, GROUND_BRASS]);
let colourOfFrame: ReturnType<typeof frameColours> = () => 'brass';
const frameColor = (frame: { netName: string | null; material: KineticWireMaterial }) =>
  frame.material === 'belt' ? BELT : frame.material === 'soft' ? SOFT : WIRE_COLOURS[colourOfFrame(frame)];

export const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
export const scene = new THREE.Scene();
let envTarget: THREE.WebGLRenderTarget | undefined;
let contextLost = false;

function buildEnvironment() {
  envTarget?.dispose();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  envTarget = pmrem.fromScene(room, 0.04);
  scene.environment = envTarget.texture;
  room.dispose();
  pmrem.dispose();
}
buildEnvironment();

canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  contextLost = true;
});
canvas.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  if (glowPass) {
    glowPass.dispose();
    glowPass = undefined;
  }
  buildEnvironment();
  if (dark) surround('night');
  for (const g of [0, 1]) {
    for (const item of [rods[g], balls[g]]) {
      item.instanceMatrix.needsUpdate = true;
      if (item.instanceColor) item.instanceColor.needsUpdate = true;
    }
  }
  draw();
});
export const TABLE = FLOOR;
const surroundings = new Surroundings(scene, FLOOR); surroundings.use('walnut');
export const camera = new THREE.PerspectiveCamera(32, 1, 1, 4000);
export const orbit = new OrbitControls(camera, canvas);
orbit.maxPolarAngle = Math.PI * 0.95;
let turntable = false;
let lastTurntableMs = 0;
let turntablePhase = 0;
let turntableBaseOffset: THREE.Vector3 | undefined;
const TURNTABLE_SWAY_RAD = (20 * Math.PI) / 180;
const TURNTABLE_SWAY_SPEED = 0.42;
let grabHandler = () => {};
export function onUserGrab(handler: () => void) { grabHandler = handler; }
export function setTurntable(active: boolean) {
  turntable = active && !prefersReducedMotion();
  lastTurntableMs = performance.now();
  turntablePhase = 0;
  turntableBaseOffset = turntable ? camera.position.clone().sub(orbit.target) : undefined;
  if (turntable) draw();
}

orbit.addEventListener('start', () => {
  cameraMove = undefined;
  if (turntable) { turntable = false; grabHandler(); }
});
orbit.addEventListener('change', () => draw());

const partsGroup = new THREE.Group(), kineticLedsGroup = new THREE.Group(), kineticPartsGroup = new THREE.Group(), marks = new THREE.Group();
export const customGroup = new THREE.Group();
scene.add(partsGroup, kineticLedsGroup, kineticPartsGroup, marks, customGroup);

const FIRST_ROOM = 2000;                                    // instances; a list that is full is replaced by one twice as long
function inst(g: THREE.BufferGeometry, m: THREE.Material, room = FIRST_ROOM) { const i = new THREE.InstancedMesh(g, m, room); i.castShadow = i.receiveShadow = true; i.frustumCulled = false; i.count = 0; scene.add(i); return i; }
/** Room for `needed` instances in list[k]; true when the list was replaced and must be filled again. */
function grow(list: THREE.InstancedMesh[], k: number, needed: number): boolean {
  const old = list[k], room = old.instanceMatrix.count; if (needed <= room) return false;
  scene.remove(old); old.dispose(); list[k] = inst(old.geometry, old.material as THREE.Material, Math.max(needed, room * 2)); return true;
}
const metal = new THREE.MeshStandardMaterial({ metalness: 0.95, roughness: 0.28 }), coat = new THREE.MeshStandardMaterial({ metalness: 0.1, roughness: 0.4 });
const solderMat = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.94, roughness: 0.18 });
const footHoleMat = new THREE.MeshStandardMaterial({ color: 0x160d07, roughness: 0.95, metalness: 0.0 });
const rod = new THREE.CylinderGeometry(1, 1, 1, 14, 1).rotateX(Math.PI / 2), ball = new THREE.SphereGeometry(1, 16, 12);
const holeDisc = new THREE.CylinderGeometry(1, 1, 0.08, 16).rotateX(Math.PI / 2);
const rods = [inst(rod, metal), inst(rod, coat)], balls = [inst(ball, metal), inst(ball, coat)], holeFillets = [inst(ball, solderMat, 256)], woodFootHoles = [inst(holeDisc, footHoleMat, 256)];
const boardHoles = new Map<string, { top: V3; bot: V3 }[]>();

export type SceneWire = { pts: V3[]; r: number; color: number; blobs: V3[]; bad?: boolean };
let from: Map<string, SceneWire> = new Map(), to: Map<string, SceneWire> = new Map(), started = 0, spots: V3[] = [];

const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Y_AXIS = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), P = new THREE.Vector3(), D = new THREE.Vector3(), C = new THREE.Color();
function near(a: V3, b: V3, p: V3) {
  const L2 = distance(a, b) ** 2 || 1, t = Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1]) + (p[2] - a[2]) * (b[2] - a[2])) / L2));
  return distance(mix(a, b, t), p);
}
function layWires(t: number): void {
  const n = [0, 0], m = [0, 0];
  let hCount = 0;
  const seenHoles: [number, number][] = [];
  for (const [key, w] of to) {
    const old = from.get(key), rawPts = old && t < 1 ? between(old.pts, w.pts, t) : w.pts, k = BARE_BRASS.has(w.color) ? 0 : 1;
    const put = (p: V3, r: number, bad: boolean) => { const g = bad ? 1 : k; balls[g].setMatrixAt(m[g], M.compose(P.set(...p), Q.identity(), D.set(r, r, r))); balls[g].setColorAt(m[g]++, C.setHex(bad ? BAD : w.color)); };
    const startFoot = isWoodFootEnd(rawPts, 'start', FLOOR);
    const endFoot = isWoodFootEnd(rawPts, 'end', FLOOR);

    // Wires lying flat on the wood sit ON top of it (z = FLOOR + r), while drilled feet extend 8 mm down into their holes with no ball.
    const onWoodVert = new Uint8Array(rawPts.length);
    for (let i = 1; i < rawPts.length; i++) {
      if (isFlatOnWoodSegment(rawPts[i - 1], rawPts[i], FLOOR)) {
        onWoodVert[i - 1] = 1;
        onWoodVert[i] = 1;
      }
    }
    const pts: V3[] = rawPts.map((pt, idx) => {
      if (idx === 0 && startFoot) return extendFootPointIntoWood(pt, rawPts[1], FOOT_HOLE_DEPTH_MM);
      if (idx === rawPts.length - 1 && endFoot) return extendFootPointIntoWood(pt, rawPts[rawPts.length - 2], FOOT_HOLE_DEPTH_MM);
      if (onWoodVert[idx] && pt[2] < FLOOR + w.r) return [pt[0], pt[1], FLOOR + w.r];
      return pt;
    });

    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], L = distance(a, b);
      if (L < 0.01) continue;
      const bad = Boolean(w.bad) || (t >= 1 && spots.some(s => near(a, b, s) < 1.6)), g = bad ? 1 : k;
      D.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).divideScalar(L); Q.setFromUnitVectors(Z, D);
      rods[g].setMatrixAt(n[g], M.compose(P.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), Q, D.set(w.r, w.r, L)));
      rods[g].setColorAt(n[g]++, C.setHex(bad ? BAD : w.color));
      if (!(i === 1 && startFoot)) put(a, w.r, bad);
      if (!(i === pts.length - 1 && endFoot)) put(b, w.r, bad);
    }

    if (t >= 1) {
      for (const j of w.blobs) {
        if (j[2] <= FLOOR + 0.05) continue; // never draw a solder ball on wood!
        put(j, w.r * JOINT, false);
      }
      const addHole = (pt: V3) => {
        if (seenHoles.some(([hx, hy]) => Math.hypot(hx - pt[0], hy - pt[1]) < 0.45)) return;
        seenHoles.push([pt[0], pt[1]]);
        const hr = Math.max(FOOT_HOLE_DIAMETER_MM * 0.5, w.r + 0.15);
        if (hCount < woodFootHoles[0].instanceMatrix.count) {
          woodFootHoles[0].setMatrixAt(hCount, M.compose(P.set(pt[0], pt[1], FLOOR + 0.02), Q.identity(), D.set(hr, hr, 1)));
        }
        hCount++;
      };
      if (startFoot) addHole(rawPts[0]);
      if (endFoot) addHole(rawPts[rawPts.length - 1]);
    }
  }
  const full = [0, 1].map(g => [grow(rods, g, n[g]), grow(balls, g, m[g])]).flat().some(Boolean) || grow(woodFootHoles, 0, hCount);
  if (full) return layWires(t);
  for (const g of [0, 1]) {
    rods[g].count = n[g]; balls[g].count = m[g];
    for (const i of [rods[g], balls[g]]) { i.instanceMatrix.needsUpdate = true; if (i.instanceColor) i.instanceColor.needsUpdate = true; }
  }
  woodFootHoles[0].count = hCount;
  woodFootHoles[0].instanceMatrix.needsUpdate = true;
}

const spotGeo = new THREE.SphereGeometry(2.6, 20, 14), spotMat = new THREE.MeshBasicMaterial({ color: BAD, transparent: true, opacity: 0.4, depthTest: false });
const amberSpotGeo = new THREE.SphereGeometry(1.4, 14, 10);
const amberMat = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.52, depthTest: true });
/** A new result on screen. */
function setMovingKineticWires(pose: KineticPose) {
  for (const k of [...to.keys()]) if (k.startsWith('kin-move:')) to.delete(k);
  for (const body of pose.movingBodies) {
    const color = frameColor(body);
    body.paths.forEach((pts, i) => {
      to.set(`kin-move:${body.id}/${i}`, { pts, r: body.wireDiameterMm / 2, color, blobs: i ? [] : body.joints });
    });
  }
  syncMountedMovingLeds(pose.movingBodies.flatMap(body => body.mountedLeds ?? []));
  syncMountedMovingParts(pose.movingBodies.flatMap(body => body.mountedParts ?? []));
}

/** A new result on screen. */
export function show(b: Built, glide = true) {
  if (glide && to.size && !playLitState) { const t = progress(); from = new Map([...to].map(([k, w]) => { const o = from.get(k); return [k, o && t < 1 ? { ...w, pts: thinned(between(o.pts, w.pts, t)) } : w]; })); started = performance.now(); }
  else { from = new Map(); started = -1e9; }
  to = new Map();
  for (const n of b.nets) n.paths.forEach((pts, i) => to.set(`${n.name}/${i}`, { pts, r: n.dia / 2 + (n.insulated ? 0.22 : 0), color: WIRE_COLOURS[wireColour(n)], blobs: i ? [] : n.joints }));
  b.supports.forEach((s, j) => s.paths.forEach((pts, i) => to.set(`support ${j}/${i}`, { pts, r: s.dia / 2, color: s.material === 'brass' ? BRASS : GND, blobs: i ? [] : s.joints })));
  if (b.kinetic) {
    colourOfFrame = frameColours(b);
    for (const st of b.kinetic.stationaryStructures) {
      const color = frameColor(st);
      st.paths.forEach((pts, i) => to.set(`kin-stat:${st.id}/${i}`, { pts, r: st.wireDiameterMm / 2, color, blobs: i ? [] : st.joints }));
    }
    for (const sw of b.kinetic.softWires) {
      sw.paths.forEach((pts, i) => to.set(`kin-soft:${sw.id}/${i}`, { pts, r: sw.diameterMm / 2, color: sw.colours?.[i] ? WIRE_COLOURS[sw.colours[i]] : SOFT, blobs: [] }));
    }
    setMovingKineticWires(b.kinetic.restPose);
  } else {
    clearMountedMovingLeds();
  }
  spots = b.faults.flatMap(f => f.at ? [f.at] : []);
  marks.clear();
  for (const s of spots) { const m = new THREE.Mesh(spotGeo, spotMat); m.position.set(...s); marks.add(m); }
  for (const run of b.closeRuns ?? []) {
    const segs = run.segments;
    if (segs.length === 0) {
      const m = new THREE.Mesh(amberSpotGeo, amberMat);
      m.position.set(...run.at);
      marks.add(m);
    } else {
      for (const [a, c] of segs) {
        const L = distance(a, c);
        if (L < 0.05) continue;
        const m = new THREE.Mesh(rod, amberMat);
        D.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]).divideScalar(L);
        m.position.set((a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2);
        m.quaternion.setFromUnitVectors(Z, D);
        m.scale.set(1.05, 1.05, L);
        marks.add(m);
      }
    }
  }
  for (const p of b.parts) { const m = meshes.get(p.id); if (m) { m.position.set(...p.pos); m.rotation.set(...(p.rot.map(THREE.MathUtils.degToRad) as V3), 'XYZ'); } }
  layHoleFillets(b);
  tint(b.faults);
  light();
  activeBasePlate = computeBuiltWoodPlate(b);
  surroundings.fit(pieceBox(), activeBasePlate); draw();
}

/** What a still circuit shows right now while it is turned on. Brightness is 0..1. */
export type StillLights = {
  brightness: Record<string, number>;
  pixels?: number[];
  screen?: string;
};
let stillLights: StillLights | undefined;

/** Paints the turned-on lamps, matrix and screen, or the room's own look again with no lights given. */
export function showStillLights(lights?: StillLights) {
  stillLights = lights;
  glow();
  light();
  paintDisplays();
  paintHalos();
  draw();
}

/** Updates moving kinetic bodies and circuit-closed LEDs in Play mode without re-routing or allocating. */
export function showKineticPose(pose: KineticPose, closed: ClosedCircuitState) {
  stillLights = undefined;
  playLitState = closed;
  from = new Map();
  started = -1e9;
  setMovingKineticWires(pose);
  glow();
  light();
  draw();
}

/** Renders a custom set of wires, fault markers, and part poses with the same brass, glide, and wood base. */
export function showWires(
  wires: (SceneWire & { key: string })[],
  faultSpots: V3[],
  partPoses: { id: string; pos: V3; rot: V3 }[],
  glide = true,
) {
  if (glide && to.size) {
    const t = progress();
    from = new Map([...to].map(([k, w]) => {
      const o = from.get(k);
      return [k, o && t < 1 ? { ...w, pts: thinned(between(o.pts, w.pts, t)) } : w];
    }));
    started = performance.now();
  } else {
    from = new Map();
    started = -1e9;
  }
  to = new Map();
  for (const w of wires) to.set(w.key, { pts: w.pts, r: w.r, color: w.color, blobs: w.blobs, bad: w.bad });
  spots = faultSpots;
  marks.clear();
  for (const s of spots) { const m = new THREE.Mesh(spotGeo, spotMat); m.position.set(...s); marks.add(m); }
  for (const p of partPoses) {
    const m = meshes.get(p.id);
    if (m) { m.position.set(...p.pos); m.rotation.set(...(p.rot.map(THREE.MathUtils.degToRad) as V3), 'XYZ'); }
  }
  activeBasePlate = undefined;
  surroundings.fit(pieceBox());
  draw();
}

/** Exits Play mode lighting so Build mode displays normally. */
export function clearPlayLighting() {
  playLitState = undefined;
  glow();
  light();
  draw();
}
const progress = () => { const t = Math.min(1, (performance.now() - started) / GLIDE); return t * (2 - t); };

const meshes = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>();
let activeBasePlate: WoodPlateFootprint | undefined;
export function currentBasePlate(): WoodPlateFootprint | undefined { return activeBasePlate; }
let lowCache = new WeakMap<THREE.BufferGeometry, Map<string, number>>();
const movingLedMeshes = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>();
const movingPartMeshes = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>();
const cachedMeshSources = new Map<string, PartMesh>();
const cachedTintedLedGeos = new Map<string, THREE.BufferGeometry>();
const cachedMovingPartGeos = new Map<string, THREE.BufferGeometry>();
let playLitState: ClosedCircuitState | undefined;
let picked: string | undefined;
let faulty = new Set<string>();
const LED_COLOURS: Record<string, number> = {
  'warm-white': 0xffd27d,
  red: 0xe8101c,
  orange: 0xf06a10,
  yellow: 0xf0c814,
  green: 0x18a838,
  blue: 0x1c50e8,
  white: 0xf0f0ea,
};
/** The generator writes the colour in the label ("LED green"); the model itself is always red. */
const ledColour = (type: string, label?: string) => isLampType(type) ? LED_COLOURS[/^LED ([\w-]+)/.exec(label ?? '')?.[1] ?? ''] : undefined;

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, value) => (value / 255) ** 2.2);

const ownMaterial = () => new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, metalness: 0.05 });
const badMaterial = new THREE.MeshStandardMaterial({ vertexColors: false, flatShading: true, color: BAD, emissive: 0x5a0c04, roughness: 0.55, metalness: 0.05 });

function clearMountedMovingLeds() {
  for (const m of movingLedMeshes.values()) m.material.dispose();
  movingLedMeshes.clear();
  kineticLedsGroup.clear();
  for (const m of movingPartMeshes.values()) m.material.dispose();
  movingPartMeshes.clear();
  kineticPartsGroup.clear();
}

function getTintedLedGeometry(partType: string, tintHex: number): THREE.BufferGeometry | undefined {
  const src = cachedMeshSources.get(partType) ?? cachedMeshSources.get('led');
  if (!src) return undefined;
  const key = `${partType}:${tintHex}`;
  let g = cachedTintedLedGeos.get(key);
  if (!g) {
    const rgb = new Float32Array(src.rgb.length);
    for (let v = 0; v < src.rgb.length; v++) rgb[v] = SRGB_TO_LINEAR[src.rgb[v]];
    const colour = new THREE.Color(tintHex);
    for (let v = 0; v < src.rgb.length; v += 3) {
      if (Math.max(src.rgb[v], src.rgb[v + 1], src.rgb[v + 2]) - Math.min(src.rgb[v], src.rgb[v + 1], src.rgb[v + 2]) > 60) {
        colour.toArray(rgb, v);
      }
    }
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(src.pos, 3)).setAttribute('color', new THREE.BufferAttribute(rgb, 3)).setIndex(new THREE.BufferAttribute(src.idx, 1));
    cachedTintedLedGeos.set(key, g);
  }
  return g;
}

function getMovingPartGeometry(partType: string): THREE.BufferGeometry | undefined {
  const src = cachedMeshSources.get(partType);
  if (!src) return undefined;
  let g = cachedMovingPartGeos.get(partType);
  if (!g) {
    const rgb = new Float32Array(src.rgb.length);
    for (let v = 0; v < src.rgb.length; v++) rgb[v] = SRGB_TO_LINEAR[src.rgb[v]];
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(src.pos, 3)).setAttribute('color', new THREE.BufferAttribute(rgb, 3)).setIndex(new THREE.BufferAttribute(src.idx, 1));
    cachedMovingPartGeos.set(partType, g);
  }
  return g;
}

function applyMovingOrientation(mesh: THREE.Mesh, rotationDeg?: V3, swingRad?: number) {
  const baseQ = rotationDeg ? Q.setFromEuler(euler(rotationDeg)).clone() : new THREE.Quaternion();
  if (swingRad) {
    mesh.quaternion.setFromAxisAngle(Y_AXIS, swingRad).multiply(baseQ);
  } else {
    mesh.quaternion.copy(baseQ);
  }
}

function syncMountedMovingLeds(list: MountedMovingLed[]) {
  if (!list.length) {
    if (movingLedMeshes.size) {
      for (const m of movingLedMeshes.values()) m.material.dispose();
      movingLedMeshes.clear();
      kineticLedsGroup.clear();
    }
    return;
  }
  const wanted = new Set(list.map(l => l.id));
  for (const [id, m] of movingLedMeshes) {
    if (!wanted.has(id)) { m.material.dispose(); kineticLedsGroup.remove(m); movingLedMeshes.delete(id); }
  }
  for (const item of list) {
    const partType = item.partType ?? 'led';
    const tintHex = LED_COLOURS[item.color] ?? LED_COLOURS.yellow;
    let m = movingLedMeshes.get(item.id);
    if (!m || m.userData.tint !== tintHex || m.userData.partType !== partType) {
      const geo = getTintedLedGeometry(partType, tintHex);
      if (!geo) continue;
      if (m) {
        m.geometry = geo;
        m.userData.tint = tintHex;
        m.userData.partType = partType;
      } else {
        m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.45, metalness: 0.05 }));
        m.castShadow = true; m.receiveShadow = true;
        m.userData.tint = tintHex;
        m.userData.partType = partType;
        movingLedMeshes.set(item.id, m);
        kineticLedsGroup.add(m);
      }
    }
    m.position.set(...item.position);
    applyMovingOrientation(m, item.rotationDeg, item.swingRad);
  }
}

function syncMountedMovingParts(list: MountedMovingPart[]) {
  if (!list.length) {
    if (movingPartMeshes.size) {
      for (const m of movingPartMeshes.values()) m.material.dispose();
      movingPartMeshes.clear();
      kineticPartsGroup.clear();
    }
    return;
  }
  const wanted = new Set(list.map(p => p.id));
  for (const [id, m] of movingPartMeshes) {
    if (!wanted.has(id)) { m.material.dispose(); kineticPartsGroup.remove(m); movingPartMeshes.delete(id); }
  }
  for (const item of list) {
    let m = movingPartMeshes.get(item.id);
    if (!m || m.userData.partType !== item.partType) {
      const geo = getMovingPartGeometry(item.partType);
      if (!geo) continue;
      if (m) {
        m.geometry = geo;
        m.userData.partType = item.partType;
      } else {
        m = new THREE.Mesh(geo, ownMaterial());
        m.castShadow = true; m.receiveShadow = true;
        m.userData.partType = item.partType;
        movingPartMeshes.set(item.id, m);
        kineticPartsGroup.add(m);
      }
    }
    m.position.set(...item.position);
    applyMovingOrientation(m, item.rotationDeg, item.swingRad);
  }
}

function layHoleFillets(b: Built): void {
  if (boardHoles.size === 0) { holeFillets[0].count = 0; holeFillets[0].instanceMatrix.needsUpdate = true; return; }
  const endpoints: { pt: V3; r: number }[] = [];
  for (const n of b.nets) {
    const r = Math.max(0.82, (n.dia * 0.5) * 1.48);
    for (const poly of n.paths) {
      if (poly.length < 2) continue;
      endpoints.push({ pt: poly[0], r }, { pt: poly[poly.length - 1], r });
    }
  }
  const items: { pt: V3; rot: V3; r: number }[] = [];
  for (const p of b.parts) {
    const holes = boardHoles.get(p.id);
    if (!holes || holes.length === 0) continue;
    for (const hole of holes) {
      const wt = rotPt(p.rot, hole.top);
      const topW: V3 = [p.pos[0] + wt[0], p.pos[1] + wt[1], p.pos[2] + wt[2]];
      const hit = endpoints.find(e => distance(e.pt, topW) < 0.2);
      if (!hit) continue;
      const wb = rotPt(p.rot, hole.bot);
      const botW: V3 = [p.pos[0] + wb[0], p.pos[1] + wb[1], p.pos[2] + wb[2]];
      items.push({ pt: topW, rot: p.rot, r: hit.r }, { pt: botW, rot: p.rot, r: hit.r });
    }
  }
  grow(holeFillets, 0, items.length);
  const mesh = holeFillets[0];
  for (let i = 0; i < items.length; i++) {
    const { pt, rot, r } = items[i];
    Q.setFromEuler(euler(rot));
    mesh.setMatrixAt(i, M.compose(P.set(...pt), Q, D.set(r, r, r * 0.58)));
  }
  mesh.count = items.length;
  mesh.instanceMatrix.needsUpdate = true;
}

export function setParts(list: { id: string; type: string; label?: string; header_pins?: boolean }[], geo: Record<string, PartMesh>, metas?: Parts) {
  for (const [type, mesh] of Object.entries(geo)) cachedMeshSources.set(type, mesh);
  const oldGeos = new Set<THREE.BufferGeometry>();
  for (const m of meshes.values()) {
    oldGeos.add(m.geometry);
    const owned = m.userData.ownMaterial as THREE.MeshStandardMaterial | undefined;
    owned?.dispose();
  }
  for (const g of oldGeos) g.dispose();
  partsGroup.clear(); meshes.clear(); boardHoles.clear(); to = new Map(); from = new Map();
  lowCache = new WeakMap();
  const made = new Map<string, THREE.BufferGeometry>();
  for (const { id, type, label, header_pins } of list) {
    const meta = metas?.[type];
    const withHeaders = Boolean(header_pins && canTakeHeaderPins(meta));
    const rawSrc = geo[type];
    const src = rawSrc && withHeaders && meta ? mergeBoardWithHeaderMeshes(rawSrc, meta, geo) : rawSrc;
    const tint = ledColour(type, label), look = `${type}${withHeaders ? '#hdr' : ''} ${tint ?? ''}`;
    if (!src) continue;
    if (meta && meta.exit_style === 'vertical' && !withHeaders) {
      boardHoles.set(id, meta.pins.map(([pinName, pt]) => {
        const leg = meta.legs?.[pinName];
        const botZ = leg && leg.pts.length >= 2 ? Math.min(...leg.pts.map(q => q[2])) : Math.max(meta.box[4], pt[2] - 1.57);
        return { top: pt, bot: [pt[0], pt[1], botZ] as V3 };
      }));
    }
    if (!made.has(look)) {
      const rgb = new Float32Array(src.rgb.length);
      for (let v = 0; v < src.rgb.length; v++) rgb[v] = SRGB_TO_LINEAR[src.rgb[v]];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(src.pos, 3)).setAttribute('color', new THREE.BufferAttribute(rgb, 3)).setIndex(new THREE.BufferAttribute(src.idx, 1));
      if (tint !== undefined) {
        const colour = new THREE.Color(tint);
        for (let v = 0; v < src.rgb.length; v += 3) if (Math.max(src.rgb[v], src.rgb[v + 1], src.rgb[v + 2]) - Math.min(src.rgb[v], src.rgb[v + 1], src.rgb[v + 2]) > 60) colour.toArray(rgb, v);     // the coloured plastic, not the grey legs
      }
      made.set(look, g);
    }
    const mat = ownMaterial();
    const m = new THREE.Mesh(made.get(look)!, mat);
    m.castShadow = m.receiveShadow = true; m.userData.id = id; m.userData.type = type; m.userData.tint = tint; m.userData.ownMaterial = mat;
    meshes.set(id, m); partsGroup.add(m);
  }
  buildDisplays();
  buildHalos();
}
function tint(faults: Fault[]) { faulty = new Set(faults.flatMap(f => f.kind === 'overlap' || f.kind === 'through' ? f.parts : [])); glow(); }
function glow() {
  for (const [id, m] of meshes) {
    const bad = faulty.has(id);
    const owned = m.userData.ownMaterial as THREE.MeshStandardMaterial;
    m.material = bad ? badMaterial : owned;
    if (!bad) {
      const lamp = isLampType(m.userData.type);
      // While a still circuit is turned on, its lamps follow the show and nothing else.
      const level = lamp ? (stillLights ? Math.min(1, Math.max(0, stillLights.brightness[id] ?? 0)) : dark ? 1 : 0) : 0;
      const lit = lamp && (stillLights ? level > 0 : playLitState ? playLitState.litPartIds.has(id) : dark);
      const emitHex = (m.userData.tint as number | undefined) ?? 0xff2408;
      owned.emissive.setHex(lit ? emitHex : id === picked ? 0x3a2a0a : 0);
      owned.emissiveIntensity = lamp && stillLights ? (lit ? 1.45 * level : 1) : lit ? 1.45 : 1;
    }
  }
  for (const [id, m] of movingLedMeshes) {
    const lit = playLitState ? playLitState.litRimLedIds.has(id) : dark;
    const emitHex = (m.userData.tint as number | undefined) ?? 0xf0c814;
    m.material.emissive.setHex(lit ? emitHex : 0);
    m.material.emissiveIntensity = lit ? 1.55 : 0;
  }
}
// --- What a turned-on circuit adds to its parts: pictures on the screens, and a glow around each lit lamp. ---
/** Where the visible glass sits on each display model, in its own millimetres, and which way its picture reads. */
const GLASS: Record<string, { centre: V3; right: V3; up: V3; width: number; height: number }> = {
  'af-4440-oled-0-91': { centre: [2.46, 9.03, -0.05], right: [-1, 0, 0], up: [0, 1, 0], width: 22.4, height: 5.6 },
  'af-938-oled-128x64': { centre: [0, -14.6, -0.05], right: [1, 0, 0], up: [0, -1, 0], width: 29.4, height: 14.7 },
  'af-5646-neopixel-5x5': { centre: [0, -2.73, 2.45], right: [1, 0, 0], up: [0, 1, 0], width: 11.5, height: 11.5 },
};
type Display = { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; shown: string };
const displays = new Map<string, Display>();

function buildDisplays() {
  for (const { mesh, texture } of displays.values()) { mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.dispose(); texture.dispose(); }
  displays.clear();
  for (const [id, part] of meshes) {
    const glass = GLASS[part.userData.type as string];
    if (!glass) continue;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = Math.round(256 * glass.height / glass.width);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(glass.width, glass.height), new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false }));
    const right = new THREE.Vector3(...glass.right), up = new THREE.Vector3(...glass.up);
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, right.clone().cross(up)));
    mesh.position.set(...glass.centre);
    mesh.visible = false;
    part.add(mesh);
    displays.set(id, { mesh, canvas, texture, shown: '' });
  }
}

function drawText(context: CanvasRenderingContext2D, text: string) {
  const { width, height } = context.canvas;
  context.fillStyle = '#05070c';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#bfe6ff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `600 ${Math.floor(Math.min(height * 0.85, width / (text.length * 0.65)))}px ui-monospace, Menlo, monospace`;
  context.fillText(text, width / 2, height * 0.54);
}

function drawPixels(context: CanvasRenderingContext2D, pixels: number[]) {
  const cell = context.canvas.width / 5;
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  pixels.forEach((pixel, index) => {
    if (!pixel) return;
    context.fillStyle = `#${pixel.toString(16).padStart(6, '0')}`;
    context.fillRect((index % 5 + 0.08) * cell, (Math.floor(index / 5) + 0.08) * cell, cell * 0.84, cell * 0.84);
  });
}

function paintDisplays() {
  for (const [id, display] of displays) {
    const matrix = isPixelMatrix(meshes.get(id)!.userData.type as string);
    const wanted = matrix ? stillLights?.pixels : stillLights?.screen;
    display.mesh.visible = wanted !== undefined;
    if (wanted === undefined || display.shown === String(wanted)) continue;
    display.shown = String(wanted);
    const context = display.canvas.getContext('2d')!;
    if (typeof wanted === 'string') drawText(context, wanted);
    else drawPixels(context, wanted);
    display.texture.needsUpdate = true;
  }
}

const halos = new Map<string, THREE.Sprite>();
const haloTexture = (() => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!, fade = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  fade.addColorStop(0, 'rgba(255,255,255,0.9)');
  fade.addColorStop(0.25, 'rgba(255,255,255,0.4)');
  fade.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = fade;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
})();

function buildHalos() {
  for (const halo of halos.values()) { halo.removeFromParent(); halo.material.dispose(); }
  halos.clear();
  for (const [id, part] of meshes) {
    if (!isLampType(part.userData.type as string)) continue;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture, color: (part.userData.tint as number | undefined) ?? 0xff2408, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    part.geometry.computeBoundingBox();
    const box = part.geometry.boundingBox!;
    halo.position.set((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.max.z - (box.max.x - box.min.x) / 2);
    halo.scale.setScalar((box.max.x - box.min.x) * 5);
    halo.visible = false;
    part.add(halo);
    halos.set(id, halo);
  }
}

function paintHalos() {
  for (const [id, halo] of halos) {
    const level = stillLights?.brightness[id] ?? 0;
    halo.visible = level > 0;
    halo.material.opacity = level;
  }
}

export function pick(id: string | undefined) { picked = id; glow(); draw(); }

const ray = new THREE.Raycaster();
const aim = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera); return ray; };
export function hit(e: PointerEvent) {
  partsGroup.updateMatrixWorld();
  const h = aim(e).intersectObjects(partsGroup.children, false)[0];
  return h && { id: h.object.userData.id as string, z: h.point.z, x: h.point.x, y: h.point.y };
}
/** The pointer ray in world space. */
export function rayAt(e: PointerEvent): THREE.Ray { return aim(e).ray.clone(); }
/** The pointer on the level plane at height z, or nothing when it looks at the sky. */
export function onPlane(e: PointerEvent, z: number) { return aim(e).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3()) ?? undefined; }

/** The lowest point of a part held at height 0 with this turn, legs included. */
export function low(id: string, rot: V3) {
  const g = meshes.get(id)?.geometry; if (!g) return 0;
  const key = `${rot[0]},${rot[1]},${rot[2]}`;
  let byRot = lowCache.get(g);
  const cached = byRot?.get(key);
  if (cached !== undefined) return cached;
  const m = new THREE.Matrix4().makeRotationFromEuler(euler(rot)).elements, p = g.getAttribute('position').array;
  let z = Infinity; for (let i = 0; i < p.length; i += 3) z = Math.min(z, m[2] * p[i] + m[6] * p[i + 1] + m[10] * p[i + 2]);
  if (!Number.isFinite(z)) z = 0;
  if (!byRot) { byRot = new Map(); lowCache.set(g, byRot); }
  if (byRot.size > 32) byRot.clear();
  byRot.set(key, z);
  return z;
}
const euler = (r: V3) => new THREE.Euler(...(r.map(THREE.MathUtils.degToRad) as V3), 'XYZ');
/** Sideways (dx degrees) spins a part, up and down (dy) tips it away or towards you, about its own middle. It tips along the table's
 *  own lines, whatever the camera angle, so a straight pull lays it flat. Near a straight position it clicks straight. */
export function roll(id: string, pos: V3, rot: V3, dx: number, dy: number): { pos: V3; rot: V3 } {
  const g = meshes.get(id)!.geometry; if (!g.boundingBox) g.computeBoundingBox();
  const mid = g.boundingBox!.getCenter(new THREE.Vector3()), q0 = new THREE.Quaternion().setFromEuler(euler(rot)), hold = mid.clone().applyQuaternion(q0);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion), rad = THREE.MathUtils.degToRad;
  if (Math.abs(right.x) >= Math.abs(right.y)) right.set(Math.sign(right.x), 0, 0); else right.set(0, Math.sign(right.y), 0);
  const q = new THREE.Quaternion().setFromAxisAngle(Z, rad(dx)).multiply(new THREE.Quaternion().setFromAxisAngle(right, rad(dy))).multiply(q0);
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q), e = m.elements;
  if ([0, 4, 8].every(c => Math.max(Math.abs(e[c]), Math.abs(e[c + 1]), Math.abs(e[c + 2])) > 0.978)) for (const c of [0, 1, 2, 4, 5, 6, 8, 9, 10]) e[c] = Math.round(e[c]);   // within 12 degrees
  const u = new THREE.Euler().setFromRotationMatrix(m, 'XYZ'), out = [u.x, u.y, u.z].map(v => Math.round(THREE.MathUtils.radToDeg(v) * 100) / 100 + 0) as V3;
  const d = hold.sub(mid.applyEuler(euler(out)));
  return { rot: out, pos: [pos[0] + d.x, pos[1] + d.y, pos[2] + d.z].map(v => Math.round(v * 1000) / 1000) as V3 };
}
/** Where a part sits on screen: the middle and top edge of its outline, and how many mm one pixel is there. */
export function onScreen(id: string) {
  const m = meshes.get(id); if (!m) return;
  m.updateMatrixWorld(); camera.updateMatrixWorld();
  const b = new THREE.Box3().setFromObject(m), v = new THREE.Vector3(), w = canvas.clientWidth, h = canvas.clientHeight;
  let x0 = Infinity, x1 = -Infinity, top = Infinity;
  for (let i = 0; i < 8; i++) { v.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(camera); const x = (v.x + 1) / 2 * w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); top = Math.min(top, (1 - v.y) / 2 * h); }
  return { x: (x0 + x1) / 2, y: top, mm: 2 * camera.position.distanceTo(b.getCenter(v)) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / h };
}
/** The mood around the piece. At night only the circuit's own LEDs shine. */
let glowPass: EffectComposer | undefined;
const MAX_LED_LIGHTS = 4;
// Keep a fixed pool of point lights in the scene so Three.js never recompiles PBR shaders on room or circuit changes.
const ledLights = Array.from({ length: MAX_LED_LIGHTS }, () => {
  const lightItem = new THREE.PointLight(0xff3a1c, 0, 0, 2);
  scene.add(lightItem);
  return lightItem;
});
let forceGlow = false;
export function setBloom(active: boolean) {
  forceGlow = active;
  if ((dark || forceGlow) && !glowPass && !contextLost) {
    glowPass = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
    glowPass.addPass(new RenderPass(scene, camera));
    glowPass.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.65, 0.85));
    glowPass.addPass(new OutputPass());
  }
  draw();
}
export function setGlowLights(lights: { pos: V3; color: number; intensity: number }[]) {
  for (const item of ledLights) item.intensity = 0;
  const step = Math.max(1, Math.ceil(lights.length / MAX_LED_LIGHTS));
  let slot = 0;
  for (let i = 0; i < lights.length && slot < MAX_LED_LIGHTS; i += step, slot++) {
    const item = ledLights[slot];
    item.color.setHex(lights[i].color);
    item.intensity = lights[i].intensity;
    item.position.set(...lights[i].pos);
  }
}
export function surround(name: SurroundingsName) {
  surroundings.use(name); dark = surroundings.preset.ledsGlow;
  if ((dark || forceGlow) && !glowPass && !contextLost) { glowPass = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })); glowPass.addPass(new RenderPass(scene, camera)); glowPass.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.7, 0.85)); glowPass.addPass(new OutputPass()); }
  glow(); light(); draw();
}
let dark = false;
function light() {
  for (const item of ledLights) item.intensity = 0;
  if (!dark && !playLitState && !stillLights) return;
  const power = dark ? 900 : 380;
  const litTargets: { mesh: THREE.Mesh; color: number; intensity: number; dz: number }[] = [];
  for (const [id, m] of meshes) {
    if (!isLampType(m.userData.type)) continue;
    if (playLitState && !playLitState.litPartIds.has(id)) continue;
    const level = stillLights ? stillLights.brightness[id] ?? 0 : 1;
    if (level <= 0) continue;
    litTargets.push({ mesh: m, color: (m.userData.tint as number | undefined) ?? 0xff3a1c, intensity: power * level, dz: 8 });
  }
  // The 5x5 matrix lights the room with the average of its pixels.
  for (const [id, m] of meshes) {
    if (!stillLights?.pixels || !isPixelMatrix(m.userData.type)) continue;
    const pixels = stillLights.pixels;
    let red = 0, green = 0, blue = 0, on = 0;
    for (const pixel of pixels) {
      if (!pixel) continue;
      red += (pixel >> 16) & 255; green += (pixel >> 8) & 255; blue += pixel & 255; on++;
    }
    if (!on) continue;
    const color = (Math.round(red / on) << 16) | (Math.round(green / on) << 8) | Math.round(blue / on);
    litTargets.push({ mesh: m, color, intensity: power * 0.6 * (on / Math.max(1, pixels.length)), dz: 4 });
  }
  for (const [id, m] of movingLedMeshes) {
    if (playLitState && !playLitState.litRimLedIds.has(id)) continue;
    litTargets.push({ mesh: m, color: (m.userData.tint as number | undefined) ?? 0xf0c814, intensity: power * 0.75, dz: 6 });
  }
  const step = Math.max(1, Math.ceil(litTargets.length / MAX_LED_LIGHTS));
  let slot = 0;
  for (let i = 0; i < litTargets.length && slot < MAX_LED_LIGHTS; i += step, slot++) {
    const t = litTargets[i];
    t.mesh.updateMatrixWorld();
    const item = ledLights[slot];
    item.color.setHex(t.color);
    item.intensity = t.intensity;
    item.position.set(0, 0, t.dz).applyMatrix4(t.mesh.matrixWorld);
  }
}
let after = () => {};
export const onDraw = (f: () => void) => { after = f; };

/** Everything that stands on the wood: the wires where they are going, kinetic assemblies, and the parts. */
function pieceBox() {
  const box = new THREE.Box3(), point = new THREE.Vector3();
  for (const wire of to.values()) for (const p of wire.pts) box.expandByPoint(point.set(...p));
  box.expandByObject(kineticLedsGroup);
  box.expandByObject(kineticPartsGroup);
  if (customGroup.children.length) box.expandByObject(customGroup);
  return box.expandByObject(partsGroup);
}
/** Collects real 3D geometry points (wire vertices + each part's tight world box corners + base top corners) for tight camera framing without empty-corner bloat. */
function pieceFitPoints(baseBox: THREE.Box3): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (const wire of to.values()) {
    for (const p of wire.pts) pts.push(new THREE.Vector3(p[0], p[1], p[2]));
  }
  const partBox = new THREE.Box3();
  for (const child of partsGroup.children) {
    partBox.setFromObject(child);
    if (partBox.isEmpty()) continue;
    for (let i = 0; i < 8; i++) {
      pts.push(new THREE.Vector3(
        i & 1 ? partBox.max.x : partBox.min.x,
        i & 2 ? partBox.max.y : partBox.min.y,
        i & 4 ? partBox.max.z : partBox.min.z,
      ));
    }
  }
  // Include the 4 front/back bottom corners of the wood slab so the wood base never clips off the bottom edge
  if (!baseBox.isEmpty()) {
    for (const x of [baseBox.min.x, baseBox.max.x]) {
      for (const y of [baseBox.min.y, baseBox.max.y]) {
        pts.push(new THREE.Vector3(x, y, baseBox.min.z));
      }
    }
  }
  return pts;
}

const FRAME_AIR = 1.07;
const CAMERA_EASE_MS = 220;
const VIEW_MARGIN_PX = 12;
let framedAspect = 0;
type Covered = { top: number; right: number; bottom: number; left: number };
let coveredByPanels = (): Covered => ({ top: 0, right: 0, bottom: 0, left: 0 });
export const keepClear = (measure: () => Covered) => { coveredByPanels = measure; };

type CameraMove = {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  started: number;
  duration: number;
};
let cameraMove: CameraMove | undefined;

const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function applyViewOffset(width: number, height: number): Covered {
  const covered = coveredByPanels();
  camera.setViewOffset(width, height, (covered.right - covered.left) / 2, (covered.bottom - covered.top) / 2, width, height);
  return covered;
}

function fitDistance(box: THREE.Box3, middle: THREE.Vector3, towards: THREE.Vector3, freeWidth: number, freeHeight: number, totalHeight: number, realPts?: THREE.Vector3[]): number {
  const v = new THREE.Vector3();
  const eye = middle.clone().add(towards);
  const look = new THREE.Matrix4().lookAt(eye, middle, Z);
  const turn = new THREE.Quaternion().setFromRotationMatrix(look).invert();
  const slope = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const slopeX = slope * Math.max(80, freeWidth) / Math.max(1, totalHeight);
  const slopeY = slope * Math.max(80, freeHeight) / Math.max(1, totalHeight);
  let distance = 0;
  if (realPts && realPts.length >= 8) {
    for (const p of realPts) {
      v.copy(p).sub(middle).applyQuaternion(turn);
      distance = Math.max(distance, v.z + Math.abs(v.x) / slopeX, v.z + Math.abs(v.y) / slopeY);
    }
  } else {
    for (let i = 0; i < 8; i++) {
      v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(middle).applyQuaternion(turn);
      distance = Math.max(distance, v.z + Math.abs(v.x) / slopeX, v.z + Math.abs(v.y) / slopeY);
    }
  }
  return distance * FRAME_AIR;
}

function moveCamera(toPos: THREE.Vector3, toTarget: THREE.Vector3, duration = CAMERA_EASE_MS) {
  if (prefersReducedMotion() || duration <= 0) {
    cameraMove = undefined;
    camera.position.copy(toPos);
    orbit.target.copy(toTarget);
    orbit.update();
    draw();
    return;
  }
  cameraMove = {
    fromPos: camera.position.clone(),
    toPos: toPos.clone(),
    fromTarget: orbit.target.clone(),
    toTarget: toTarget.clone(),
    started: performance.now(),
    duration,
  };
  draw();
}

/** Look at all of it from the front, a little above (or from an explicit unit direction `customTowards`). */
export function frame(customTowards?: THREE.Vector3) {
  cameraMove = undefined;
  const piece = pieceBox();
  const box = surroundings.fit(piece, activeBasePlate);
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const covered = applyViewOffset(width, height);
  const freeWidth = Math.max(80, width - covered.left - covered.right);
  const freeHeight = Math.max(80, height - covered.top - covered.bottom);
  const portrait = freeWidth < freeHeight;
  const size = piece.isEmpty() ? box.getSize(new THREE.Vector3()) : piece.getSize(new THREE.Vector3());
  const isTall = size.z > 65;
  // Center on the sculpture itself (not pulled down by the thick wood slab) so tall sculptures fill the free frame above buttons.
  const middle = piece.isEmpty() ? box.getCenter(new THREE.Vector3()) : piece.getCenter(new THREE.Vector3());
  if (isTall) middle.z -= 3;
  const towards = customTowards
    ? customTowards.clone().normalize()
    : new THREE.Vector3(
        ...(isTall
          ? (portrait ? [0.38, -1, 0.22] : [0.32, -1, 0.18])
          : (portrait ? [0.95, -0.8, 0.95] : [0.45, -1, 0.72])),
      ).normalize();
  const fitPts = pieceFitPoints(box);
  const air = isTall ? 1.03 : FRAME_AIR;
  const distance = (fitDistance(box, middle, towards, freeWidth, freeHeight, height, fitPts) / FRAME_AIR) * air;
  camera.up.copy(Z);
  camera.position.copy(middle).addScaledVector(towards, distance);
  orbit.target.copy(middle);
  orbit.update();
  if (turntable) {
    turntableBaseOffset = camera.position.clone().sub(orbit.target);
    turntablePhase = 0;
  }
  framedAspect = width / height;
  draw();
}

/** Turn the camera toward one 3D fault point, easing smoothly (instant with reduced motion). */
export function focus(point: V3) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  applyViewOffset(width, height);
  const target = new THREE.Vector3(...point);
  const offset = camera.position.clone().sub(orbit.target);
  const currentDistance = offset.length();
  const towards = currentDistance > 1e-3 ? offset.normalize() : new THREE.Vector3(0.45, -1, 0.72).normalize();
  const box = pieceBox();
  const radius = box.isEmpty() ? 60 : box.getSize(new THREE.Vector3()).length() / 2;
  const focusDistance = Math.min(Math.max(currentDistance, 85), Math.max(85, radius * 1.65));
  moveCamera(target.clone().addScaledVector(towards, focusDistance), target, CAMERA_EASE_MS);
}

/** If any part of the piece sits outside the free area, ease the camera back so all of it is visible. */
export function ensureInView(animate = true) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const piece = pieceBox();
  if (piece.isEmpty()) return;
  const covered = applyViewOffset(width, height);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const left = covered.left + VIEW_MARGIN_PX;
  const right = width - covered.right - VIEW_MARGIN_PX;
  const top = covered.top + VIEW_MARGIN_PX;
  const bottom = height - covered.bottom - VIEW_MARGIN_PX;
  const corner = new THREE.Vector3();
  let allInside = true;
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? piece.max.x : piece.min.x, i & 2 ? piece.max.y : piece.min.y, i & 4 ? piece.max.z : piece.min.z).project(camera);
    const sx = (corner.x + 1) / 2 * width;
    const sy = (1 - corner.y) / 2 * height;
    if (corner.z < -1 || corner.z > 1 || sx < left || sx > right || sy < top || sy > bottom) {
      allInside = false;
      break;
    }
  }
  if (allInside) { draw(); return; }
  const fullBox = surroundings.fit(piece, activeBasePlate);
  const middle = fullBox.getCenter(new THREE.Vector3());
  const offset = camera.position.clone().sub(orbit.target);
  const currentDistance = offset.length();
  const towards = currentDistance > 1e-3 ? offset.normalize() : new THREE.Vector3(0.45, -1, 0.72).normalize();
  const freeWidth = Math.max(80, width - covered.left - covered.right);
  const freeHeight = Math.max(80, height - covered.top - covered.bottom);
  const required = fitDistance(fullBox, middle, towards, freeWidth, freeHeight, height);
  const distance = Math.max(currentDistance, required);
  moveCamera(middle.clone().addScaledVector(towards, distance), middle, animate ? CAMERA_EASE_MS : 0);
}

/** Update the camera offset when side/bottom panels open or close, keeping the piece in the free area. */
export function refreshFreeArea() {
  ensureInView(true);
}

export function partMeshIds(): string[] {
  return [...meshes.keys()];
}

/** Screen-space bounds of the whole sculpture (parts + wires + kinetic) vs free area, for framing verification. */
export function screenBounds() {
  const piece = pieceBox();
  const width = canvas.clientWidth, height = canvas.clientHeight;
  const covered = coveredByPanels();
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const c = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    c.set(i & 1 ? piece.max.x : piece.min.x, i & 2 ? piece.max.y : piece.min.y, i & 4 ? piece.max.z : piece.min.z).project(camera);
    const sx = (c.x + 1) / 2 * width;
    const sy = (1 - c.y) / 2 * height;
    if (sx < minX) minX = sx;
    if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy;
    if (sy > maxY) maxY = sy;
  }
  return {
    width,
    height,
    free: { left: covered.left, right: width - covered.right, top: covered.top, bottom: height - covered.bottom },
    box: { left: Math.round(minX), right: Math.round(maxX), top: Math.round(minY), bottom: Math.round(maxY) },
  };
}

export function isContextLost(): boolean {
  return contextLost;
}

let queued = false;
export function draw() { if (!queued) { queued = true; requestAnimationFrame(render); } }
export function render() {
  queued = false;
  if (contextLost) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const pr = Math.min(devicePixelRatio, 2);
  if (canvas.width !== Math.floor(w * pr) || canvas.height !== Math.floor(h * pr)) {
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    applyViewOffset(w, h);
    camera.updateProjectionMatrix();
  }
  if (cameraMove) {
    const elapsed = Math.min(1, (performance.now() - cameraMove.started) / cameraMove.duration);
    const eased = 1 - (1 - elapsed) ** 3;
    camera.position.lerpVectors(cameraMove.fromPos, cameraMove.toPos, eased);
    orbit.target.lerpVectors(cameraMove.fromTarget, cameraMove.toTarget, eased);
    orbit.update();
    if (elapsed >= 1) cameraMove = undefined;
  }
  if (turntable && !prefersReducedMotion() && !cameraMove) {
    const now = performance.now();
    const dtSec = Math.min(0.05, Math.max(0, (now - lastTurntableMs) / 1000));
    lastTurntableMs = now;
    if (!turntableBaseOffset) turntableBaseOffset = camera.position.clone().sub(orbit.target);
    turntablePhase += dtSec * TURNTABLE_SWAY_SPEED;
    const swayAngle = Math.sin(turntablePhase) * TURNTABLE_SWAY_RAD;
    const off = turntableBaseOffset.clone().applyAxisAngle(Z, swayAngle);
    camera.position.copy(orbit.target).add(off);
    orbit.update();
  }
  const t = progress();
  layWires(t);
  if ((dark || forceGlow) && glowPass) { glowPass.setPixelRatio(pr); glowPass.setSize(w, h); glowPass.render(); } else renderer.render(scene, camera);
  after();
  if (t < 1 || cameraMove || (turntable && !prefersReducedMotion())) draw();
}
/** Turning a phone, or a very different window, frames the piece again; small changes leave the view alone. */
new ResizeObserver(() => {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const aspect = width / height;
  if (framedAspect && Math.abs(Math.log(aspect / framedAspect)) > 0.2) frame();
  else { applyViewOffset(width, height); draw(); }
}).observe(canvas);
