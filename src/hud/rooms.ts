// Room palettes shared by the 3D surroundings and the page HUD.
// Each room defines the six design tokens (room, surface, ink, quietInk, brass, fault)
// with at least 4.5:1 text contrast on both room and surface.

export type RoomName = 'walnut' | 'gallery' | 'studio' | 'night';

export type RoomPalette = {
  room: string;
  surface: string;
  ink: string;
  quietInk: string;
  brass: string;
  fault: string;
  onBrass: string;
  dangerSurface: string;
  dangerInk: string;
  line: string;
  scheme: 'dark' | 'light';
  table: number;
};

export const ROOM_NAMES: readonly RoomName[] = ['walnut', 'gallery', 'studio', 'night'];

export const ROOMS: Record<RoomName, RoomPalette> = {
  walnut: {
    room: '#171311',
    surface: '#221c18',
    ink: '#f2ece1',
    quietInk: '#b8aa99',
    brass: '#dfa948',
    fault: '#ff6b57',
    onBrass: '#171311',
    dangerSurface: '#6e140b',
    dangerInk: '#ffffff',
    line: '#3d332c',
    scheme: 'dark',
    table: 0x1f1916,
  },
  gallery: {
    room: '#e6e2da',
    surface: '#f5f2eb',
    ink: '#1b1916',
    quietInk: '#544e45',
    brass: '#7a530d',
    fault: '#b02015',
    onBrass: '#f5f2eb',
    dangerSurface: '#9e1c12',
    dangerInk: '#ffffff',
    line: '#cbc4b8',
    scheme: 'light',
    table: 0xede9e1,
  },
  studio: {
    room: '#14171a',
    surface: '#1d2227',
    ink: '#edf0f2',
    quietInk: '#9ea8b3',
    brass: '#deb04e',
    fault: '#ff6b5b',
    onBrass: '#14171a',
    dangerSurface: '#6e140b',
    dangerInk: '#ffffff',
    line: '#333b44',
    scheme: 'dark',
    table: 0x1b1f23,
  },
  night: {
    room: '#08070d',
    surface: '#12101a',
    ink: '#ede9f5',
    quietInk: '#a29bb3',
    brass: '#d9a441',
    fault: '#ff6454',
    onBrass: '#08070d',
    dangerSurface: '#6e120a',
    dangerInk: '#ffffff',
    line: '#282438',
    scheme: 'dark',
    table: 0x14111c,
  },
};

export function hexToNumber(hex: string): number {
  return parseInt(hex.slice(1), 16);
}

/** WCAG 2.1 relative luminance for a #rrggbb colour. */
export function relativeLuminance(hex: string): number {
  const value = hexToNumber(hex);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(channel => {
    const scaled = channel / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG 2.1 contrast ratio between two #rrggbb colours. */
export function contrastRatio(foreground: string, background: string): number {
  const light = relativeLuminance(foreground);
  const dark = relativeLuminance(background);
  return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
}
