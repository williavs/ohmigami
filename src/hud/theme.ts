// Applies a room's six design colours (and supporting surfaces) to the document
// so the page and 3D scene form one picture.
import { ROOM_NAMES, ROOMS, type RoomName } from './rooms.ts';

const STORAGE_KEY = 'ohmigami-surroundings';
const LEGACY_STORAGE_KEY = 'wire-studio surroundings';

export function isRoomName(value: string | null): value is RoomName {
  return value !== null && (ROOM_NAMES as readonly string[]).includes(value);
}

export function applyRoomPalette(name: RoomName) {
  const palette = ROOMS[name];
  const root = document.documentElement;
  root.dataset.room = name;
  root.style.colorScheme = palette.scheme;
  root.style.setProperty('--room', palette.room);
  root.style.setProperty('--surface', palette.surface);
  root.style.setProperty('--ink', palette.ink);
  root.style.setProperty('--quiet-ink', palette.quietInk);
  root.style.setProperty('--brass', palette.brass);
  root.style.setProperty('--fault', palette.fault);
  root.style.setProperty('--on-brass', palette.onBrass);
  root.style.setProperty('--danger-surface', palette.dangerSurface);
  root.style.setProperty('--danger-ink', palette.dangerInk);
  root.style.setProperty('--line', palette.line);
}

export function loadSavedRoom(): RoomName {
  const saved = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
  return isRoomName(saved) ? saved : 'walnut';
}

export function saveRoom(name: RoomName) {
  localStorage.setItem(STORAGE_KEY, name);
}

export function bindRoomPicker(picker: HTMLSelectElement, onChange: (room: RoomName) => void): RoomName {
  const initial = loadSavedRoom();
  picker.value = initial;
  applyRoomPalette(initial);
  onChange(initial);
  picker.onchange = () => {
    const chosen: RoomName = isRoomName(picker.value) ? picker.value : 'walnut';
    saveRoom(chosen);
    applyRoomPalette(chosen);
    onChange(chosen);
  };
  return initial;
}
