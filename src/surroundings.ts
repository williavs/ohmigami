// What the sculpture stands on and is lit by. One preset per mood; the sculpture itself never changes.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

import { ROOMS, hexToNumber, type RoomName } from './hud/rooms.ts';

export type SurroundingsName = RoomName;
type Light = { color: number; intensity: number };
type Preset = { background: number; table: number; ambient: number; key: Light; rim: Light; base: 'walnut' | 'plaster'; ledsGlow: boolean };

export const PRESETS: Record<SurroundingsName, Preset> = {
  walnut: { background: hexToNumber(ROOMS.walnut.room), table: ROOMS.walnut.table, ambient: 0.6, key: { color: 0xffe6c4, intensity: 3 }, rim: { color: 0xffb070, intensity: 1.6 }, base: 'walnut', ledsGlow: false },
  gallery: { background: hexToNumber(ROOMS.gallery.room), table: ROOMS.gallery.table, ambient: 0.8, key: { color: 0xfff6e8, intensity: 2.6 }, rim: { color: 0xdfe9ff, intensity: 0.8 }, base: 'plaster', ledsGlow: false },
  studio: { background: hexToNumber(ROOMS.studio.room), table: ROOMS.studio.table, ambient: 0.7, key: { color: 0xffffff, intensity: 2.8 }, rim: { color: 0x9fc4ff, intensity: 1.8 }, base: 'walnut', ledsGlow: false },
  night: { background: hexToNumber(ROOMS.night.room), table: ROOMS.night.table, ambient: 0.14, key: { color: 0x8a7cff, intensity: 0.35 }, rim: { color: 0x5a3cff, intensity: 2.6 }, base: 'walnut', ledsGlow: true },
};

const BASE_THICKNESS = 14, BASE_MARGIN = 11, BASE_EDGE = 2.5;    // mm
const TABLE_RADIUS = 900;                                         // mm

function canvasTexture(width: number, height: number, paint: (context: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  paint(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 8;
  return texture;
}

/** Long wavy grain lines over a warm ground, seeded so the board looks the same every time. */
function walnutTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(1024, 512, context => {
    let seed = 11; const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    context.fillStyle = '#4a2f1f'; context.fillRect(0, 0, 1024, 512);
    for (let line = 0; line < 420; line++) {
      const y = random() * 512, drift = 6 + random() * 14, phase = random() * 6;
      context.strokeStyle = random() < 0.6 ? `rgba(24,13,7,${0.05 + random() * 0.2})` : `rgba(140,96,62,${0.04 + random() * 0.12})`;
      context.lineWidth = 0.5 + random() * 2.2;
      context.beginPath();
      for (let x = 0; x <= 1024; x += 32) context.lineTo(x, y + Math.sin(x / 190 + phase) * drift + Math.sin(x / 61 + phase * 2) * 1.5);
      context.stroke();
    }
  });
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Fades the table into the background, so there is no horizon line. */
const fadeTexture = () => canvasTexture(256, 256, context => {
  const fade = context.createRadialGradient(128, 128, 20, 128, 128, 128);
  fade.addColorStop(0, '#fff'); fade.addColorStop(0.35, '#999'); fade.addColorStop(1, '#000');
  context.fillStyle = fade; context.fillRect(0, 0, 256, 256);
});

export class Surroundings {
  readonly group = new THREE.Group();
  readonly key = new THREE.DirectionalLight();
  private readonly rim = new THREE.DirectionalLight();
  private readonly table = new THREE.Mesh(new THREE.CircleGeometry(TABLE_RADIUS, 64), new THREE.MeshStandardMaterial({ roughness: 0.9, transparent: true, alphaMap: fadeTexture() }));
  private readonly base = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
  private readonly walnut = walnutTexture();
  preset = PRESETS.walnut;

  constructor(private readonly scene: THREE.Scene, private readonly standsAt: number) {
    this.key.castShadow = true; this.key.shadow.mapSize.set(2048, 2048); this.key.shadow.radius = 5; this.key.shadow.bias = -0.0008;
    this.table.receiveShadow = this.base.receiveShadow = this.base.castShadow = true;
    this.group.add(this.key, this.key.target, this.rim, this.rim.target, this.table, this.base);
    scene.add(this.group);
  }

  use(name: SurroundingsName) {
    const preset = this.preset = PRESETS[name];
    this.scene.background = new THREE.Color(preset.background);
    this.scene.environmentIntensity = preset.ambient;
    this.key.color.set(preset.key.color); this.key.intensity = preset.key.intensity;
    this.rim.color.set(preset.rim.color); this.rim.intensity = preset.rim.intensity;
    this.table.material.color.set(preset.table);
    const wood = preset.base === 'walnut';
    Object.assign(this.base.material, { map: wood ? this.walnut : null, roughness: wood ? 0.48 : 0.85 });
    this.base.material.color.set(wood ? 0xffffff : 0xf4f1ea); this.base.material.needsUpdate = true;
  }

  private lastBaseSize: [number, number, number] | undefined;

  /** Fits the board and the lights to the piece; uses `explicitBase` when supplied so page & base.json agree 100%. */
  fit(
    piece: THREE.Box3,
    explicitBase?: { xMinMm: number; xMaxMm: number; yMinMm: number; yMaxMm: number; baseThicknessMm?: number },
  ): THREE.Box3 {
    const safePiece = piece.isEmpty()
      ? new THREE.Box3(new THREE.Vector3(-20, -20, this.standsAt), new THREE.Vector3(20, 20, this.standsAt + 20))
      : piece;
    const size = safePiece.getSize(new THREE.Vector3()), middle = safePiece.getCenter(new THREE.Vector3()), radius = Math.max(10, size.length() / 2);
    const thick = explicitBase?.baseThicknessMm ?? BASE_THICKNESS;
    const baseW = explicitBase ? Math.max(10, explicitBase.xMaxMm - explicitBase.xMinMm) : Math.max(10, size.x + 2 * BASE_MARGIN);
    const baseH = explicitBase ? Math.max(10, explicitBase.yMaxMm - explicitBase.yMinMm) : Math.max(10, size.y + 2 * BASE_MARGIN);
    const baseCx = explicitBase ? (explicitBase.xMinMm + explicitBase.xMaxMm) * 0.5 : middle.x;
    const baseCy = explicitBase ? (explicitBase.yMinMm + explicitBase.yMaxMm) * 0.5 : middle.y;
    if (
      !this.lastBaseSize ||
      Math.abs(this.lastBaseSize[0] - baseW) > 0.05 ||
      Math.abs(this.lastBaseSize[1] - baseH) > 0.05 ||
      Math.abs(this.lastBaseSize[2] - thick) > 0.05
    ) {
      this.base.geometry.dispose();
      this.base.geometry = new RoundedBoxGeometry(baseW, baseH, thick, 4, BASE_EDGE);
      this.lastBaseSize = [baseW, baseH, thick];
    }
    this.base.position.set(baseCx, baseCy, this.standsAt - thick / 2);
    this.table.position.set(baseCx, baseCy, this.standsAt - thick);
    const reach = Math.max(radius, Math.hypot(baseW, baseH) * 0.5) + 2 * BASE_MARGIN;
    this.key.target.position.copy(middle); this.key.position.copy(middle).add(new THREE.Vector3(-0.7, -0.5, 1.15).multiplyScalar(reach * 2));
    this.rim.target.position.copy(middle); this.rim.position.copy(middle).add(new THREE.Vector3(0.9, 1.1, 0.5).multiplyScalar(reach * 2));
    Object.assign(this.key.shadow.camera, { left: -reach * 1.6, right: reach * 1.6, top: reach * 1.6, bottom: -reach * 1.6, near: 1, far: reach * 6 });
    this.key.shadow.camera.updateProjectionMatrix();
    return safePiece.clone().union(new THREE.Box3().setFromObject(this.base));
  }
}
