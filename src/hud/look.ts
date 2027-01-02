// "Look" sheet: one place to try wire styles and rooms on THIS sculpture with small live pictures.
// Styles that do not fit are omitted with one plain line explaining why. Sculpture stays visible while trying.
import { build, isRouterStyle, STYLE_OPTIONS, styleSuitability } from '../engine/index.ts';
import type { Built, PartMesh, Parts, RouterStyle, Spec, V3 } from '../types.ts';
import { ROOMS, type RoomName } from './rooms.ts';
import { frameColours, wireColour, type WireColour } from '../wire-colour.ts';

export const ROOM_OPTIONS: readonly { id: RoomName; label: string }[] = [
  { id: 'walnut', label: 'Walnut' },
  { id: 'gallery', label: 'White gallery' },
  { id: 'studio', label: 'Dark studio' },
  { id: 'night', label: 'Night, LEDs on' },
];

export type LookSheetElements = {
  sheet: HTMLElement;
  toggleButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  body: HTMLElement;
};

export type LookSheetHandlers = {
  getSpec: () => Spec | undefined;
  getBuilt: () => Built | undefined;
  getMetas: () => Parts;
  getMeshes: () => Record<string, PartMesh>;
  getRoom: () => RoomName;
  getSculptureStyle: () => RouterStyle;
  onSelectStyle: (style: RouterStyle) => void;
  onSelectRoom: (room: RoomName) => void;
  onVisibilityChange: (open: boolean) => void;
};

const THUMB_W = 136;
const THUMB_H = 82;

const partColorCache = new Map<string, string>();

function dominantPartColor(type: string, meshes: Record<string, PartMesh>): string {
  const cached = partColorCache.get(type);
  if (cached) return cached;
  const mesh = meshes[type];
  if (!mesh || mesh.rgb.length < 3) return '#6f7882';
  let r = 0, g = 0, b = 0, n = 0;
  const step = Math.max(3, Math.floor(mesh.rgb.length / 900) * 3);
  for (let i = 0; i < mesh.rgb.length; i += step) {
    r += mesh.rgb[i];
    g += mesh.rgb[i + 1];
    b += mesh.rgb[i + 2];
    n++;
  }
  const color = n ? `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})` : '#6f7882';
  partColorCache.set(type, color);
  return color;
}

function tableHex(num: number): string {
  return `#${num.toString(16).padStart(6, '0')}`;
}

function isLedType(type: string): boolean {
  return type === 'led' || type.startsWith('kc-led-');
}

function drawSculptureThumb(
  canvas: HTMLCanvasElement,
  built: Built,
  meshes: Record<string, PartMesh>,
  room: RoomName,
) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = THUMB_W * dpr;
  canvas.height = THUMB_H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  const palette = ROOMS[room];
  const isLight = palette.scheme === 'light';
  const isNight = room === 'night';

  // Backdrop and subtle table strip.
  ctx.fillStyle = palette.room;
  ctx.fillRect(0, 0, THUMB_W, THUMB_H);
  ctx.fillStyle = tableHex(palette.table);
  ctx.fillRect(0, THUMB_H * 0.68, THUMB_W, THUMB_H * 0.32);
  ctx.fillStyle = palette.line;
  ctx.fillRect(0, Math.round(THUMB_H * 0.68), THUMB_W, 1);

  // Collect all 3D points to frame tightly.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const addPt = (p: V3) => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[2] > maxZ) maxZ = p[2];
  };
  for (const part of built.parts) {
    addPt([part.box[0], part.box[2], part.box[4]]);
    addPt([part.box[1], part.box[3], part.box[5]]);
  }
  for (const net of built.nets) for (const path of net.paths) for (const pt of path) addPt(pt);
  for (const sup of built.supports) for (const path of sup.paths) for (const pt of path) addPt(pt);
  if (built.kinetic) {
    for (const grp of built.kinetic.stationaryStructures) for (const path of grp.paths) for (const pt of path) addPt(pt);
    for (const sw of built.kinetic.softWires) for (const path of sw.paths) for (const pt of path) addPt(pt);
    for (const body of built.kinetic.restPose.movingBodies) for (const path of body.paths) for (const pt of path) addPt(pt);
  }
  if (!Number.isFinite(minX)) return;

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const isTall = (maxZ - minZ) > 65;

  // 3/4 view basis (right, up, depth).
  const az = 0.42;
  const el = isTall ? 0.24 : 0.48;
  const cosAz = Math.cos(az), sinAz = Math.sin(az);
  const cosEl = Math.cos(el), sinEl = Math.sin(el);

  const rx = cosAz, ry = sinAz, rz = 0;
  const ux = -sinAz * sinEl, uy = cosAz * sinEl, uz = cosEl;
  const dx = sinAz * cosEl, dy = -cosAz * cosEl, dz = sinEl;

  const projectRaw = (p: V3): [number, number, number] => {
    const x = p[0] - cx, y = p[1] - cy, z = p[2] - cz;
    return [x * rx + y * ry + z * rz, x * ux + y * uy + z * uz, x * dx + y * dy + z * dz];
  };

  let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
  const fitPt = (p: V3) => {
    const [u, v] = projectRaw(p);
    if (u < pMinX) pMinX = u;
    if (u > pMaxX) pMaxX = u;
    if (v < pMinY) pMinY = v;
    if (v > pMaxY) pMaxY = v;
  };
  for (const x of [minX, maxX]) for (const y of [minY, maxY]) for (const z of [minZ, maxZ]) fitPt([x, y, z]);
  const spanX = Math.max(10, pMaxX - pMinX);
  const spanY = Math.max(10, pMaxY - pMinY);
  const scale = Math.min((THUMB_W - 18) / spanX, (THUMB_H - 16) / spanY);
  const midU = (pMinX + pMaxX) * 0.5;
  const midV = (pMinY + pMaxY) * 0.5;

  const toScreen = (p: V3): [number, number, number] => {
    const [u, v, d] = projectRaw(p);
    return [THUMB_W * 0.5 + (u - midU) * scale, THUMB_H * 0.52 - (v - midV) * scale, d];
  };

  type DrawOp = { depth: number; draw: () => void };
  const ops: DrawOp[] = [];

  const brassColor = isLight ? '#b07b1c' : '#dfa948';
  const gndColor = isLight ? '#232328' : '#5e636e';
  const pwrColor = '#c42420';
  const softColor = '#c97a36';
  const wireColours: Record<WireColour, string> = { red: pwrColor, black: gndColor, brass: brassColor, orange: softColor, 'red brass': isLight ? '#b9643a' : '#e29560', 'black brass': isLight ? '#7d6233' : '#b08c4e' };

  const queuePath = (pts: V3[], color: string, widthPx: number) => {
    for (let i = 1; i < pts.length; i++) {
      const a = toScreen(pts[i - 1]);
      const b = toScreen(pts[i]);
      ops.push({
        depth: (a[2] + b[2]) * 0.5,
        draw: () => {
          ctx.strokeStyle = color;
          ctx.lineWidth = widthPx;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();
        },
      });
    }
  };

  for (const net of built.nets) {
    const color = wireColours[wireColour(net)];
    for (const path of net.paths) queuePath(path, color, 1.8);
  }
  for (const sup of built.supports) {
    for (const path of sup.paths) queuePath(path, brassColor, 1.6);
  }
  if (built.kinetic) {
    const colourOf = frameColours(built);
    const frameColor = (frame: Parameters<typeof colourOf>[0]) => frame.material === 'belt' ? '#2c3038' : wireColours[colourOf(frame)];
    for (const grp of built.kinetic.stationaryStructures) {
      const c = frameColor(grp);
      const w = Math.max(1.3, Math.min(2.6, grp.wireDiameterMm * 1.1));
      for (const path of grp.paths) queuePath(path, c, w);
    }
    for (const sw of built.kinetic.softWires) {
      sw.paths.forEach((path, i) => queuePath(path, sw.colours?.[i] ? wireColours[sw.colours[i]] : softColor, 1.2));
    }
    for (const body of built.kinetic.restPose.movingBodies) {
      const c = frameColor(body);
      const w = Math.max(1.3, Math.min(2.6, body.wireDiameterMm * 1.1));
      for (const path of body.paths) queuePath(path, c, w);
    }
  }

  for (const part of built.parts) {
    const [x0, x1, y0, y1, z0, z1] = part.box;
    const corners: V3[] = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity, dSum = 0;
    for (const c of corners) {
      const [sx, sy, sd] = toScreen(c);
      if (sx < sx0) sx0 = sx;
      if (sx > sx1) sx1 = sx;
      if (sy < sy0) sy0 = sy;
      if (sy > sy1) sy1 = sy;
      dSum += sd;
    }
    const w = Math.max(3, sx1 - sx0);
    const h = Math.max(3, sy1 - sy0);
    const fill = isNight && isLedType(part.type) ? '#ff5233' : dominantPartColor(part.type, meshes);
    const ledGlow = isNight && isLedType(part.type);
    ops.push({
      depth: dSum / 8 + 0.5,
      draw: () => {
        if (ledGlow) {
          ctx.fillStyle = 'rgba(255, 86, 48, 0.38)';
          ctx.beginPath();
          ctx.arc((sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5, Math.max(6, Math.max(w, h) * 0.9), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = fill;
        ctx.fillRect(sx0, sy0, w, h);
        ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.28)' : 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 0.75;
        ctx.strokeRect(sx0, sy0, w, h);
      },
    });
  }

  if (isNight && built.kinetic) {
    for (const body of built.kinetic.restPose.movingBodies) {
      for (const led of body.mountedLeds ?? []) {
        const [sx, sy, sd] = toScreen(led.position);
        ops.push({
          depth: sd + 2,
          draw: () => {
            ctx.fillStyle = 'rgba(240, 200, 32, 0.45)';
            ctx.beginPath();
            ctx.arc(sx, sy, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffe066';
            ctx.beginPath();
            ctx.arc(sx, sy, 2, 0, Math.PI * 2);
            ctx.fill();
          },
        });
      }
    }
  }

  ops.sort((a, b) => a.depth - b.depth);
  for (const op of ops) op.draw();
}

function summarizeHiddenStyles(
  spec: Spec,
  hidden: { label: string; reason: string }[],
): string {
  if (hidden.length === 0) return '';
  if (spec.kinetic) {
    return 'Other styles are hidden because moving sculptures keep their own brass frame.';
  }
  const uniqueReasons = [...new Set(hidden.map(h => h.reason))];
  const names = hidden.map(h => h.label).join(', ');
  if (uniqueReasons.length === 1) {
    return `${names} hidden: ${uniqueReasons[0]}`;
  }
  return `Hidden for this sculpture: ${hidden.map(h => `${h.label} (${h.reason.replace(/\.$/, '')})`).join('; ')}.`;
}

export class LookSheet {
  private openState = false;
  private moreShapesOpen = false;
  private styleCacheSig = '';
  private styleBuiltCache = new Map<RouterStyle, Built>();
  private renderToken = 0;

  constructor(
    private readonly elements: LookSheetElements,
    private readonly handlers: LookSheetHandlers,
  ) {
    this.elements.toggleButton.onclick = () => this.setOpen(!this.openState);
    this.elements.closeButton.onclick = () => this.setOpen(false);
    this.syncOpenAttributes();
  }

  get isOpen(): boolean {
    return this.openState;
  }

  setOpen(open: boolean) {
    if (this.openState === open) return;
    this.openState = open;
    if (!open) {
      this.renderToken++;
      this.moreShapesOpen = false;
    }
    this.syncOpenAttributes();
    if (open) this.render();
    this.handlers.onVisibilityChange(open);
  }

  refresh() {
    if (this.openState) this.render();
  }

  private syncOpenAttributes() {
    this.elements.sheet.classList.toggle('open', this.openState);
    this.elements.sheet.hidden = !this.openState;
    this.elements.toggleButton.setAttribute('aria-expanded', String(this.openState));
  }

  private previewSpecSignature(spec: Spec): string {
    return JSON.stringify({
      parts: spec.parts.map(p => [p.id, p.type, p.pos, p.rot ?? null]),
      nets: spec.nets.map(n => [n.name, n.pins]),
      dia: spec.defaults?.wire_dia_mm ?? 1,
      kinetic: Boolean(spec.kinetic),
    });
  }

  private builtForStyle(spec: Spec, style: RouterStyle, currentStyle: RouterStyle, currentBuilt: Built): Built {
    if (style === currentStyle) return currentBuilt;
    const sig = this.previewSpecSignature(spec);
    if (sig !== this.styleCacheSig) {
      this.styleCacheSig = sig;
      this.styleBuiltCache.clear();
    }
    const cached = this.styleBuiltCache.get(style);
    if (cached) return cached;
    const previewSpec: Spec = { ...spec, config: { ...spec.config, style } };
    const result = build(previewSpec, this.handlers.getMetas(), { mode: 'fast', arrange: false });
    this.styleBuiltCache.set(style, result);
    return result;
  }

  private render() {
    const body = this.elements.body;
    body.replaceChildren();
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    if (!spec || !built) return;

    const metas = this.handlers.getMetas();
    const meshes = this.handlers.getMeshes();
    const currentRoom = this.handlers.getRoom();
    const currentStyle: RouterStyle = isRouterStyle(spec.config?.style) ? spec.config.style : 'minimal';

    // Wire styles section
    const styleSection = document.createElement('section');
    styleSection.className = 'look-section';

    const styleHeading = document.createElement('h3');
    styleHeading.className = 'look-heading';
    styleHeading.textContent = 'Wire style';
    styleSection.append(styleHeading);

    const fitting: typeof STYLE_OPTIONS[number][] = [];
    const hidden: { label: string; reason: string }[] = [];
    for (const item of STYLE_OPTIONS) {
      const check = styleSuitability(spec, metas, item.id);
      if (check.ok) fitting.push(item);
      else hidden.push({ label: item.label, reason: check.reason });
    }

    const compactOption = fitting.find(item => item.id === 'compact');
    const sculptureOptions = fitting.filter(item => item.id !== 'compact');
    const preferredSculpture = this.handlers.getSculptureStyle();
    const defaultSculptureStyle: RouterStyle =
      sculptureOptions.find(item => item.id === preferredSculpture)?.id ??
      sculptureOptions.find(item => item.id === 'minimal')?.id ??
      sculptureOptions[0]?.id ??
      'minimal';
    const activeSculptureStyle: RouterStyle =
      currentStyle !== 'compact' && sculptureOptions.some(item => item.id === currentStyle)
        ? currentStyle
        : defaultSculptureStyle;

    const token = ++this.renderToken;
    const sig = this.previewSpecSignature(spec);
    if (sig !== this.styleCacheSig) {
      this.styleCacheSig = sig;
      this.styleBuiltCache.clear();
    }

    const queuePreview = (
      list: { style: RouterStyle; canvas: HTMLCanvasElement }[],
      style: RouterStyle,
      canvas: HTMLCanvasElement,
    ) => {
      const cached = style === currentStyle ? built : this.styleBuiltCache.get(style);
      drawSculptureThumb(canvas, cached ?? built, meshes, currentRoom);
      if (!cached && spec.parts.length < 30) list.push({ style, canvas });
    };

    const runPreviewQueue = (list: { style: RouterStyle; canvas: HTMLCanvasElement }[]) => {
      const step = () => {
        if (token !== this.renderToken || !this.openState || list.length === 0) return;
        const next = list.shift()!;
        const previewBuilt = this.builtForStyle(spec, next.style, currentStyle, built);
        drawSculptureThumb(next.canvas, previewBuilt, meshes, currentRoom);
        if (list.length > 0) requestAnimationFrame(step);
      };
      if (list.length > 0) requestAnimationFrame(step);
    };

    const primaryPending: { style: RouterStyle; canvas: HTMLCanvasElement }[] = [];
    const primaryGrid = document.createElement('div');
    primaryGrid.className = 'look-grid';

    if (compactOption) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'look-card';
      card.dataset.lookStyle = 'compact';
      card.dataset.lookMode = 'compact';
      const active = currentStyle === 'compact';
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
      card.title = compactOption.description;

      const canvas = document.createElement('canvas');
      canvas.className = 'look-thumb';
      canvas.width = THUMB_W;
      canvas.height = THUMB_H;
      queuePreview(primaryPending, 'compact', canvas);

      const label = document.createElement('span');
      label.className = 'look-card-label';
      label.textContent = 'Compact';

      card.append(canvas, label);
      card.onclick = () => {
        if (currentStyle !== 'compact') {
          this.handlers.onSelectStyle('compact');
        }
      };
      primaryGrid.append(card);
    }

    if (sculptureOptions.length > 0) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'look-card';
      card.dataset.lookStyle = defaultSculptureStyle;
      card.dataset.lookMode = 'sculpture';
      const active = currentStyle !== 'compact';
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
      const activeInfo = sculptureOptions.find(item => item.id === activeSculptureStyle);
      if (activeInfo) card.title = activeInfo.description;

      const canvas = document.createElement('canvas');
      canvas.className = 'look-thumb';
      canvas.width = THUMB_W;
      canvas.height = THUMB_H;
      queuePreview(primaryPending, activeSculptureStyle, canvas);

      const label = document.createElement('span');
      label.className = 'look-card-label';
      label.textContent = 'Sculpture';

      card.append(canvas, label);
      card.onclick = () => {
        if (currentStyle === 'compact') {
          this.handlers.onSelectStyle(defaultSculptureStyle);
        }
      };
      primaryGrid.append(card);
    }

    if (primaryGrid.childElementCount > 0) {
      styleSection.append(primaryGrid);
      runPreviewQueue(primaryPending);
    }

    const hiddenLine = summarizeHiddenStyles(spec, hidden);
    if (sculptureOptions.length > 1) {
      const details = document.createElement('details');
      details.className = 'look-more-shapes';
      details.open = this.moreShapesOpen;

      const summary = document.createElement('summary');
      summary.textContent = 'More shapes';
      details.append(summary);

      const extraPending: { style: RouterStyle; canvas: HTMLCanvasElement }[] = [];
      let extraRendered = false;
      const extraGrid = document.createElement('div');
      extraGrid.className = 'look-grid';

      for (const item of sculptureOptions) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'look-card';
        card.dataset.lookStyle = item.id;
        card.dataset.lookExtraShape = item.id;
        const active = item.id === currentStyle;
        card.classList.toggle('active', active);
        card.setAttribute('aria-pressed', String(active));
        card.title = item.description;

        const canvas = document.createElement('canvas');
        canvas.className = 'look-thumb';
        canvas.width = THUMB_W;
        canvas.height = THUMB_H;
        queuePreview(extraPending, item.id, canvas);

        const label = document.createElement('span');
        label.className = 'look-card-label';
        label.textContent = item.label;

        card.append(canvas, label);
        card.onclick = () => {
          if (item.id !== currentStyle) {
            this.handlers.onSelectStyle(item.id);
          }
        };
        extraGrid.append(card);
      }
      details.append(extraGrid);

      if (hiddenLine) {
        const note = document.createElement('p');
        note.className = 'look-note';
        note.textContent = hiddenLine;
        details.append(note);
      }

      const startExtraPreviews = () => {
        if (extraRendered) return;
        extraRendered = true;
        runPreviewQueue(extraPending);
      };
      details.addEventListener('toggle', () => {
        this.moreShapesOpen = details.open;
        if (details.open) startExtraPreviews();
      });
      if (details.open) startExtraPreviews();

      styleSection.append(details);
    } else if (hiddenLine) {
      const note = document.createElement('p');
      note.className = 'look-note';
      note.textContent = hiddenLine;
      styleSection.append(note);
    }

    body.append(styleSection);

    // Rooms section
    const roomSection = document.createElement('section');
    roomSection.className = 'look-section';

    const roomHeading = document.createElement('h3');
    roomHeading.className = 'look-heading';
    roomHeading.textContent = 'Room';
    roomSection.append(roomHeading);

    const roomGrid = document.createElement('div');
    roomGrid.className = 'look-grid';
    for (const roomOpt of ROOM_OPTIONS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'look-card';
      card.dataset.lookRoom = roomOpt.id;
      const active = roomOpt.id === currentRoom;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));

      const canvas = document.createElement('canvas');
      canvas.className = 'look-thumb';
      canvas.width = THUMB_W;
      canvas.height = THUMB_H;
      drawSculptureThumb(canvas, built, meshes, roomOpt.id);

      const label = document.createElement('span');
      label.className = 'look-card-label';
      label.textContent = roomOpt.label;

      card.append(canvas, label);
      card.onclick = () => {
        if (roomOpt.id !== currentRoom) {
          this.handlers.onSelectRoom(roomOpt.id);
        }
      };
      roomGrid.append(card);
    }
    roomSection.append(roomGrid);
    body.append(roomSection);
  }
}
