// Validates uploaded circuit JSON files before they touch any live state, with plain-word errors.
import { isKineticSpec } from './kinetic/index.ts';
import type { PartsCatalog } from './parts-library.ts';
import type { Spec } from './types.ts';

export const MAX_SPEC_FILE_BYTES = 1024 * 1024;

export function parseAndValidateSpecText(text: string, catalog: Pick<PartsCatalog, 'byId'>): Spec {
  if (!text.trim()) {
    throw new Error('That file is empty. Choose a saved circuit .json file.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not a valid circuit file. Choose a saved .json circuit.');
  }
  return validateSpecObject(raw, catalog);
}

export function validateSpecObject(raw: unknown, catalog: Pick<PartsCatalog, 'byId'>): Spec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('That file is not a circuit file: expected a JSON object with parts and nets.');
  }
  const candidate = raw as Partial<Spec>;
  if (!Array.isArray(candidate.parts) || !Array.isArray(candidate.nets)) {
    throw new Error('That file is not a circuit spec: it needs parts and nets.');
  }
  if (candidate.parts.length === 0) {
    throw new Error('That circuit has no parts.');
  }
  const seenIds = new Set<string>();
  for (const part of candidate.parts) {
    if (
      !part || typeof part !== 'object' ||
      typeof part.id !== 'string' || !part.id.trim() ||
      typeof part.type !== 'string' || !part.type.trim() ||
      !Array.isArray(part.pos) || part.pos.length !== 3 || !part.pos.every(Number.isFinite)
    ) {
      throw new Error('That file is not a circuit spec: every part needs an id, a type and a 3D position.');
    }
    if (seenIds.has(part.id)) {
      throw new Error(`That circuit lists part "${part.id}" more than once.`);
    }
    seenIds.add(part.id);
    if (part.rot !== undefined) {
      if (!Array.isArray(part.rot) || part.rot.length !== 3 || !part.rot.every(Number.isFinite)) {
        throw new Error(`Part "${part.id}" has an invalid rotation.`);
      }
    }
    if (part.header_pins !== undefined && typeof part.header_pins !== 'boolean') {
      throw new Error(`Part "${part.id}" has an invalid header_pins flag.`);
    }
  }
  for (const net of candidate.nets) {
    if (
      !net || typeof net !== 'object' ||
      typeof net.name !== 'string' || !net.name.trim() ||
      !Array.isArray(net.pins) ||
      !net.pins.every(pin =>
        Array.isArray(pin) && pin.length === 2 &&
        typeof pin[0] === 'string' && typeof pin[1] === 'string',
      )
    ) {
      throw new Error('That file is not a circuit spec: every net needs a name and a list of [part, pin] pairs.');
    }
  }
  if (candidate.parts.some(part => part.type === 'af-3777-tt-motor')) {
    throw new Error(
      'This file uses the removed yellow plastic TT gear motor (af-3777-tt-motor), which is no longer allowed. Replace it with the small metal N20 gearmotor (n20-gearmotor) or bare 130 DC toy motor (af-711-dc-toy-motor).',
    );
  }
  const unknownTypes = [...new Set(candidate.parts.map(part => part.type))].filter(type => !catalog.byId[type]);
  if (unknownTypes.length > 0) {
    throw new Error(`This circuit uses unknown part type${unknownTypes.length > 1 ? 's' : ''}: ${unknownTypes.join(', ')}.`);
  }
  if (candidate.kinetic !== undefined && !isKineticSpec(candidate.kinetic)) {
    throw new Error('That circuit has an invalid kinetic moving-part definition.');
  }
  return candidate as Spec;
}
