// The contract between the engine (src/engine/, no DOM, no three) and the page.
import type { BuiltKinetic, KineticSpec } from './kinetic/types.ts';
export type { BuiltKinetic, KineticSpec };
export type V3 = [number, number, number];

/** A harness spec (_inbox/*.json). Unknown fields are kept as they are, so a saved file is still the harness's file.
 *  When a part is swapped to a library entry from public/lib/index.json, `part_source` is set to `'library'`
 *  and `Spec.library` records the format marker and library types used (not known to the Python harness). */
export type SpecPart = { id: string; type: string; pos: V3; rot?: V3; label?: string; part_source?: 'library'; header_pins?: boolean; [k: string]: unknown };
export type SpecNet = { name: string; pins: [string, string][]; insulated?: boolean; [k: string]: unknown };
export type SpecLibraryMark = { format: string; note: string; parts: string[] };
export type Spec = { title?: string; description?: string; defaults?: { lead_len_mm?: number; wire_dia_mm?: number; [k: string]: unknown }; config?: Record<string, unknown>; library?: SpecLibraryMark; kinetic?: KineticSpec; parts: SpecPart[]; nets: SpecNet[]; [k: string]: unknown };

export type PinLeg = { pts: V3[]; r: number };

/** One entry of public/parts/index.json (or public/lib/index.json). Local frame, mm, lead_len 5. */
export type PartMeta = {
  pins: [string, V3][];                                       // in the registry's order
  legs?: Record<string, PinLeg>;                              // per-pin bare-metal leg polyline (tip to body entry) and half-width r, measured from real solid
  box: [number, number, number, number, number, number];      // x0 x1 y0 y1 z0 z1 of the built shape
  footprint?: [number, number, number, number];               // x0 x1 y0 y1, catalog parts only
  top_z: number; clear_r: number;
  exit_style: 'radial' | 'vertical';
  display: boolean; actuator_top: boolean; upright: boolean; heavy: boolean;
  gap?: string;                                               // set when there is no real STEP behind it (a procedural stand-in): the page says so
  verts: number; tris: number;                                // <mesh ?? type>.bin = Float32 xyz*verts, Uint32 idx*3*tris, Uint8 rgb*verts (little endian)
  name?: string;                                              // plain-language name (public/lib)
  sub?: string;                                               // quiet second line: body shape and maker code (public/lib)
  kind?: string;                                              // part category (public/lib)
  credit?: string;                                            // licence attribution (public/lib)
  source?: string;                                            // upstream STEP source path (public/lib)
  mesh?: string;                                              // shared mesh stem when different from id (<mesh ?? id>.bin)
  joined?: [string, string][];                                // internally joined pins (public/lib)
};
export type Parts = Record<string, PartMeta>;
export type PartMesh = { pos: Float32Array; idx: Uint32Array; rgb: Uint8Array };

export type RouterStyle = 'minimal' | 'arcs' | 'hoop' | 'lighthouse' | 'compact' | 'box';

export type Net = { name: string; kind: 'gnd' | 'pwr' | 'signal'; dia: number; insulated?: boolean; paths: V3[][]; rawPaths?: V3[][]; joints: V3[] };
export type Fault = {
  kind: 'touch' | 'short' | 'close' | 'through' | 'overlap' | 'open' | 'stand' | 'moved' | 'unknown' | 'power' | 'kinetic' | 'loose';
  text: string;                                               // one plain sentence for the user
  nets: string[]; parts: string[]; at?: V3;
  extra?: boolean;                                            // found by us, not by the harness: left out of the parity counts
};
export type BuiltWork = {
  astarPops: number;
  rounds: number;
  cleanChecks: number;
  strengthEvals: number;
};

export type ClosePowerRun = {
  plusNet: string;
  groundNet: string;
  minGapMm: number;
  lengthMm: number;
  overhang: boolean;
  insulated: boolean;
  nearPartId?: string;
  nearPartLabel: string;
  reason: string;
  at: V3;
  segments: [V3, V3][];
  text: string;
};

export type Built = {
  parts: { id: string; type: string; pos: V3; rot: V3; box: PartMeta['box']; header_pins?: boolean }[];   // as placed, world box
  nets: Net[];
  heights: Record<string, number>;                            // the layer each signal net runs at; hand it back as `prev` to keep routes calm
  supports: { paths: V3[][]; joints: V3[]; dia: number; partId?: string; material?: 'brass' | 'gnd' }[];
  kinetic?: BuiltKinetic;
  faults: Fault[];
  closeRuns?: ClosePowerRun[];
  timedOut?: boolean;
  work?: BuiltWork;
  ms: number;
};
