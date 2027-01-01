// Renders small real-model pictures from each part's STEP mesh once, using one shared offscreen WebGL canvas.
// Transparent background lets the active room surface show through with zero re-renders on theme switch.
import * as THREE from 'three';
import type { CatalogEntry } from '../parts-library.ts';
import type { PartMesh } from '../types.ts';

const THUMB_W = 128;
const THUMB_H = 96;
const RENDERS_PER_FRAME = 2;

type Waiter = (dataUrl: string) => void;

export class ThumbnailCache {
  private readonly cache = new Map<string, string>();
  private readonly waiters = new Map<string, Set<Waiter>>();
  private readonly pendingMesh = new Set<string>();
  private readonly readyQueue: { key: string; mesh: PartMesh }[] = [];
  private rafScheduled = false;

  private renderer: THREE.WebGLRenderer | undefined;
  private scene: THREE.Scene | undefined;
  private camera: THREE.PerspectiveCamera | undefined;
  private holder: THREE.Group | undefined;
  private contextLost = false;

  constructor(private readonly loadMesh: (id: string) => Promise<PartMesh | undefined>) {}

  /** Returns the cached data URL immediately if already rendered. */
  get(entry: CatalogEntry): string | undefined {
    return this.cache.get(entry.meshUrl);
  }

  /** Requests the real-model thumbnail for an entry; invokes onReady once rendered. */
  request(entry: CatalogEntry, onReady: Waiter): () => void {
    const key = entry.meshUrl;
    const cached = this.cache.get(key);
    if (cached) {
      onReady(cached);
      return () => {};
    }

    let set = this.waiters.get(key);
    if (!set) {
      set = new Set();
      this.waiters.set(key, set);
    }
    set.add(onReady);

    if (!this.pendingMesh.has(key)) {
      this.pendingMesh.add(key);
      this.loadMesh(entry.id)
        .then(mesh => {
          if (!mesh) {
            this.pendingMesh.delete(key);
            return;
          }
          this.readyQueue.push({ key, mesh });
          this.scheduleFrame();
        })
        .catch(() => {
          this.pendingMesh.delete(key);
        });
    }

    return () => {
      const listeners = this.waiters.get(key);
      if (!listeners) return;
      listeners.delete(onReady);
      if (listeners.size === 0) this.waiters.delete(key);
    };
  }

  /** Pre-warms a list of entries (e.g. the 16 Usual parts) quietly across animation frames. */
  prewarm(entries: readonly CatalogEntry[]) {
    for (const entry of entries) {
      if (this.cache.has(entry.meshUrl) || this.pendingMesh.has(entry.meshUrl)) continue;
      this.pendingMesh.add(entry.meshUrl);
      this.loadMesh(entry.id)
        .then(mesh => {
          if (!mesh) {
            this.pendingMesh.delete(entry.meshUrl);
            return;
          }
          this.readyQueue.push({ key: entry.meshUrl, mesh });
          this.scheduleFrame();
        })
        .catch(() => {
          this.pendingMesh.delete(entry.meshUrl);
        });
    }
  }

  private scheduleFrame() {
    if (this.rafScheduled || this.readyQueue.length === 0) return;
    this.rafScheduled = true;
    requestAnimationFrame(() => {
      this.rafScheduled = false;
      this.drainBatch();
    });
  }

  private drainBatch() {
    if (this.contextLost || this.readyQueue.length === 0) return;
    let count = 0;
    while (count < RENDERS_PER_FRAME && this.readyQueue.length > 0) {
      const item = this.readyQueue.shift()!;
      if (this.cache.has(item.key)) continue;
      const url = this.renderOne(item.mesh);
      this.pendingMesh.delete(item.key);
      if (url) {
        this.cache.set(item.key, url);
        const listeners = this.waiters.get(item.key);
        if (listeners) {
          this.waiters.delete(item.key);
          for (const cb of listeners) cb(url);
        }
      }
      count++;
    }
    if (this.readyQueue.length > 0) this.scheduleFrame();
  }

  private ensureRenderer(): boolean {
    if (this.renderer) return !this.contextLost;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = THUMB_W;
      canvas.height = THUMB_H;
      canvas.addEventListener('webglcontextlost', e => {
        e.preventDefault();
        this.contextLost = true;
      });
      canvas.addEventListener('webglcontextrestored', () => {
        this.contextLost = false;
        this.scheduleFrame();
      });

      const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'low-power',
      });
      renderer.setClearColor(0x000000, 0);
      renderer.setPixelRatio(1);
      renderer.setSize(THUMB_W, THUMB_H, false);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(32, THUMB_W / THUMB_H, 0.1, 1000);
      camera.up.set(0, 0, 1);

      const hemi = new THREE.HemisphereLight(0xfff9f0, 0x524840, 1.5);
      const key = new THREE.DirectionalLight(0xffffff, 1.55);
      key.position.set(22, -32, 36);
      const rim = new THREE.DirectionalLight(0xffe6bd, 0.8);
      rim.position.set(-24, 20, 16);
      scene.add(hemi, key, rim);

      const holder = new THREE.Group();
      holder.rotation.set(0.42, 0, 0.65, 'ZXY');
      scene.add(holder);

      this.renderer = renderer;
      this.scene = scene;
      this.camera = camera;
      this.holder = holder;
      return true;
    } catch {
      return false;
    }
  }

  private renderOne(partMesh: PartMesh): string | undefined {
    if (!this.ensureRenderer() || !this.renderer || !this.scene || !this.camera || !this.holder) {
      return undefined;
    }

    const rgb = Float32Array.from(partMesh.rgb, value => (value / 255) ** 2.2);
    const geometry = new THREE.BufferGeometry();
    geometry
      .setAttribute('position', new THREE.BufferAttribute(partMesh.pos, 3))
      .setAttribute('color', new THREE.BufferAttribute(rgb, 3))
      .setIndex(new THREE.BufferAttribute(partMesh.idx, 1));
    geometry.computeBoundingBox();

    const box = geometry.boundingBox!;
    const centre = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.5,
      metalness: 0.08,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(-centre.x, -centre.y, -centre.z);
    this.holder.add(mesh);

    const radius = Math.max(1.5, size.length() / 2);
    const distance = (radius / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.18;
    this.camera.position.set(0, -distance, distance * 0.24);
    this.camera.lookAt(0, 0, 0);
    this.camera.near = Math.max(0.05, distance / 100);
    this.camera.far = distance * 20;
    this.camera.updateProjectionMatrix();

    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.renderer.domElement.toDataURL('image/png');

    this.holder.remove(mesh);
    geometry.dispose();
    material.dispose();
    return dataUrl;
  }
}
