// Lightweight 3D preview of a single part in the Parts Shelf, turning smoothly under pointer/finger or arrow keys.
import * as THREE from 'three';
import { ROOMS, hexToNumber, type RoomName } from '../hud/rooms.ts';
import type { PartMesh } from '../types.ts';

const YAW_PER_PX = 0.012;
const PITCH_PER_PX = 0.01;
const KEY_STEP = 0.22;
const MIN_PITCH = -1.2;
const MAX_PITCH = 1.2;

export class PartPreview {
  private renderer: THREE.WebGLRenderer | undefined;
  private scene: THREE.Scene | undefined;
  private camera: THREE.PerspectiveCamera | undefined;
  private holder: THREE.Group | undefined;
  private mesh: THREE.Mesh | undefined;
  private yaw = 0.65;
  private pitch = 0.42;
  private room: RoomName = 'walnut';
  private drag: { pointerId: number; x: number; y: number } | undefined;
  private contextLost = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.contextLost = true;
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.render();
    });
    this.bindControls();
  }

  setRoom(room: RoomName) {
    this.room = room;
    if (this.scene) {
      this.scene.background = new THREE.Color(hexToNumber(ROOMS[room].room));
      this.render();
    }
  }

  show(partMesh: PartMesh) {
    this.ensureRenderer();
    if (!this.holder || !this.camera) return;

    if (this.mesh) {
      this.mesh.geometry.dispose();
      (this.mesh.material as THREE.Material).dispose();
      this.holder.clear();
      this.mesh = undefined;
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
      roughness: 0.52,
      metalness: 0.08,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.position.set(-centre.x, -centre.y, -centre.z);
    this.holder.add(this.mesh);

    const radius = Math.max(2, size.length() / 2);
    const distance = (radius / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.28;
    this.camera.position.set(0, -distance, distance * 0.25);
    this.camera.lookAt(0, 0, 0);
    this.camera.near = Math.max(0.1, distance / 100);
    this.camera.far = distance * 20;
    this.camera.updateProjectionMatrix();

    this.yaw = 0.65;
    this.pitch = 0.42;
    this.applyRotation();
    this.render();
  }

  clear() {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      (this.mesh.material as THREE.Material).dispose();
      this.holder?.clear();
      this.mesh = undefined;
    }
    this.render();
  }

  render() {
    if (this.contextLost || !this.renderer || !this.scene || !this.camera) return;
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.floor(width * ratio) || this.canvas.height !== Math.floor(height * ratio)) {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    this.renderer.render(this.scene, this.camera);
  }

  private ensureRenderer() {
    if (this.renderer) return;
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(hexToNumber(ROOMS[this.room].room));

    const camera = new THREE.PerspectiveCamera(34, 1.6, 0.1, 1000);
    camera.up.set(0, 0, 1);

    const hemi = new THREE.HemisphereLight(0xfff7ec, 0x3b332c, 1.35);
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(20, -30, 35);
    const rim = new THREE.DirectionalLight(0xffe4b8, 0.65);
    rim.position.set(-25, 22, 14);
    scene.add(hemi, key, rim);

    const holder = new THREE.Group();
    scene.add(holder);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.holder = holder;

    new ResizeObserver(() => this.render()).observe(this.canvas);
  }

  private applyRotation() {
    if (!this.holder) return;
    this.holder.rotation.set(this.pitch, 0, this.yaw, 'ZXY');
  }

  private bindControls() {
    this.canvas.addEventListener('pointerdown', event => {
      if (event.button || this.drag) return;
      this.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      this.canvas.setPointerCapture(event.pointerId);
      this.canvas.style.cursor = 'grabbing';
    });

    this.canvas.addEventListener('pointermove', event => {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      const dx = event.clientX - this.drag.x;
      const dy = event.clientY - this.drag.y;
      this.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      this.yaw += dx * YAW_PER_PX;
      this.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, this.pitch + dy * PITCH_PER_PX));
      this.applyRotation();
      this.render();
    });

    const release = (event: PointerEvent) => {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      this.drag = undefined;
      this.canvas.style.cursor = '';
    };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);

    this.canvas.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft') this.yaw -= KEY_STEP;
      else if (event.key === 'ArrowRight') this.yaw += KEY_STEP;
      else if (event.key === 'ArrowUp') this.pitch = Math.max(MIN_PITCH, this.pitch - KEY_STEP);
      else if (event.key === 'ArrowDown') this.pitch = Math.min(MAX_PITCH, this.pitch + KEY_STEP);
      else return;
      event.preventDefault();
      this.applyRotation();
      this.render();
    });
  }
}
