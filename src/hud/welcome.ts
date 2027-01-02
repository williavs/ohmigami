// Welcome view: opens on one finished desk sculpture turning slowly that you can grab at once,
// with "Make your own" as the main button, a quiet "More" disclosure for extra openers,
// and a two-group gallery ("Build for your desk" and "Showpieces") derived from real spec data.
import { assetUrl } from '../asset-url.ts';
import type { SurroundingsName } from '../surroundings.ts';
import type { RouterStyle } from '../types.ts';
import rawGalleryFacts from './gallery-facts.json' with { type: 'json' };

/** Single constant choosing the Welcome page hero sculpture and room. */
export const WELCOME_HERO = {
  slug: 'traffic-lights-compact-3d',
  room: 'walnut' as SurroundingsName,
} as const;

export type GalleryGroup = 'desk' | 'showpieces';

export type GalleryFact = {
  slug: string;
  group: GalleryGroup;
  parts: number;
  sizeCm: [number, number, number];
  power: string;
};

export const GALLERY_FACTS: readonly GalleryFact[] = rawGalleryFacts as GalleryFact[];

export const GALLERY_FACTS_BY_SLUG: Readonly<Record<string, GalleryFact>> = Object.fromEntries(
  GALLERY_FACTS.map(fact => [fact.slug, fact]),
);

export const GALLERY_GROUPS: readonly { id: GalleryGroup; heading: string }[] = [
  { id: 'desk', heading: 'Build for your desk' },
  { id: 'showpieces', heading: 'Showpieces' },
];

export type GalleryTileSpec = {
  slug: string;
  title: string;
  whatItDoes?: string;
  style: RouterStyle;
  room: SurroundingsName;
  imageUrl: string;
};

export const GALLERY_TILES: readonly GalleryTileSpec[] = [
  { slug: 'ferris-wheel-3d', title: 'Ferris wheel', whatItDoes: 'Turning brass wheel with speed knob and glowing rim.', style: 'minimal', room: 'night', imageUrl: 'gallery/ferris-wheel-3d.png' },
  { slug: 'carousel-3d', title: 'Brass carousel', whatItDoes: 'Spinning brass canopy and horses with uplights.', style: 'minimal', room: 'walnut', imageUrl: 'gallery/carousel-3d.png' },
  { slug: 'light-theremin-3d', title: 'Light theremin', whatItDoes: 'Wave your hand over the sensor to sweep the pitch, with a mute switch.', style: 'minimal', room: 'studio', imageUrl: 'gallery/light-theremin-3d.png' },
  { slug: 'reaction-game-3d', title: 'Reaction game', whatItDoes: 'Wait for the green lamp, slap the button, and see your reaction time in ms.', style: 'minimal', room: 'studio', imageUrl: 'gallery/reaction-game-3d.png' },
  { slug: 'electronic-dice-3d', title: 'Electronic dice', whatItDoes: 'Press to roll seven red LEDs in a die face until they settle on 1 to 6.', style: 'minimal', room: 'night', imageUrl: 'gallery/electronic-dice-3d.png' },
  { slug: 'mood-lamp-3d', title: 'RGB mood lamp', whatItDoes: 'Turn three knobs to mix red, green, and blue light into any colour.', style: 'lighthouse', room: 'night', imageUrl: 'gallery/mood-lamp-3d.png' },
  { slug: 'blowout-candle-3d', title: 'Flicker candle', whatItDoes: 'Warm flame flickers like a real candle — blow on the mic to put it out.', style: 'lighthouse', room: 'night', imageUrl: 'gallery/blowout-candle-3d.png' },
  { slug: 'running-lights-3d', title: 'Running lights', whatItDoes: 'Eight LEDs chase in a loop on a 555 and CD4017 counter with a speed knob.', style: 'arcs', room: 'night', imageUrl: 'gallery/running-lights-3d.png' },
  { slug: 'morse-key-3d', title: 'Brass Morse key', whatItDoes: 'Tap the springy brass wire key to send dots and dashes in tone and amber light.', style: 'minimal', room: 'walnut', imageUrl: 'gallery/morse-key-3d.png' },
  { slug: 'night-light-3d', title: 'Night light', whatItDoes: 'Comes on by itself when the room gets dark, with a knob to set dusk level.', style: 'minimal', room: 'night', imageUrl: 'gallery/night-light-3d.png' },
  { slug: 'heartbeat-3d', title: 'Heartbeat lamp', whatItDoes: 'A glowing red lamp that pulses in a steady lub-dub heartbeat rhythm.', style: 'lighthouse', room: 'night', imageUrl: 'gallery/heartbeat-3d.png' },
  { slug: 'desk-thermometer-3d', title: 'Desk thermometer', whatItDoes: 'Shows room temperature in C or F on an OLED screen (Pico sensor) with three LEDs.', style: 'minimal', room: 'walnut', imageUrl: 'gallery/desk-thermometer-3d.png' },
  { slug: 'music-box-3d', title: 'Brass music box', whatItDoes: 'Press the button to play melodies on a piezo while three LEDs dance to the notes.', style: 'lighthouse', room: 'night', imageUrl: 'gallery/music-box-3d.png' },
  { slug: 'pixel-art-lamp-3d', title: 'Pixel art lamp', whatItDoes: 'Turn and click the rotary dial to cycle 25-pixel colour scenes on a 5x5 matrix.', style: 'minimal', room: 'night', imageUrl: 'gallery/pixel-art-lamp-3d.png' },
  { slug: 'pico-triple-blink-3d', title: 'Tall traffic lights', whatItDoes: 'Red, yellow, and green lamps cycle like a street crossing with a walk button.', style: 'lighthouse', room: 'night', imageUrl: 'gallery/pico-triple-blink-3d.png' },
  { slug: 'traffic-lights-compact-3d', title: 'Traffic lights', whatItDoes: 'Three lights and a walk button, soldered straight to a Pico.', style: 'minimal', room: 'walnut', imageUrl: 'gallery/traffic-lights-compact-3d.png' },
  { slug: '18650-lantern-3d', title: 'Brass lantern', whatItDoes: 'Flip the switch for a portable warm three-lamp brass lantern on one 18650 cell.', style: 'minimal', room: 'night', imageUrl: 'gallery/18650-lantern-3d.png' },
  { slug: 'flapping-bird-3d', title: 'Flapping bird', whatItDoes: 'Motorized brass bird with articulated flapping wings.', style: 'minimal', room: 'walnut', imageUrl: 'gallery/flapping-bird-3d.png' },
  { slug: 'helicopter-3d', title: 'Spinning helicopter', whatItDoes: 'Motorized brass helicopter with glowing LED rotor blades.', style: 'minimal', room: 'night', imageUrl: 'gallery/helicopter-3d.png' },
  { slug: 'servo-gate-3d', title: 'Pico servo gate', whatItDoes: 'Servo tips a bare brass wire arm to switch on two lamps.', style: 'minimal', room: 'studio', imageUrl: 'gallery/servo-gate-3d.png' },
  { slug: 'oil-rig-3d', title: 'Pumpjack oil rig', whatItDoes: 'Motorized brass pumpjack nodding beside a lit derrick.', style: 'minimal', room: 'studio', imageUrl: 'gallery/oil-rig-3d.png' },
  { slug: 'radar-3d', title: 'Brass radar dish', whatItDoes: 'Sweeping brass mesh radar dish driven by an N20 gearmotor.', style: 'minimal', room: 'night', imageUrl: 'gallery/radar-3d.png' },
  { slug: 'rocket-pad-3d', title: 'Rocket launch pad', whatItDoes: 'Static brass gantry and rocket tower with pulsing launch lights.', style: 'minimal', room: 'night', imageUrl: 'gallery/rocket-pad-3d.png' },
];

export function formatGalleryFacts(fact: GalleryFact): string {
  const partText = fact.parts === 1 ? '1 part' : `${fact.parts} parts`;
  return `${partText}, ${fact.sizeCm[0]} x ${fact.sizeCm[1]} cm, ${fact.power}`;
}

export function galleryStyleForSlug(slug: string): RouterStyle | undefined {
  return GALLERY_TILES.find(tile => tile.slug === slug)?.style;
}

export type GroupedGallerySection = {
  id: GalleryGroup;
  heading: string;
  items: { tile: GalleryTileSpec; fact?: GalleryFact }[];
};

export function groupGalleryTiles(
  tiles: readonly GalleryTileSpec[],
  facts: readonly GalleryFact[] = GALLERY_FACTS,
): GroupedGallerySection[] {
  const factIndex = new Map<string, { fact: GalleryFact; order: number }>();
  facts.forEach((fact, order) => factIndex.set(fact.slug, { fact, order }));

  const buckets: Record<GalleryGroup, { tile: GalleryTileSpec; fact?: GalleryFact; order: number }[]> = {
    desk: [],
    showpieces: [],
  };

  tiles.forEach((tile, fallbackOrder) => {
    const entry = factIndex.get(tile.slug);
    const group: GalleryGroup = entry?.fact.group ?? 'desk';
    buckets[group].push({
      tile,
      fact: entry?.fact,
      order: entry ? entry.order : facts.length + fallbackOrder,
    });
  });

  return GALLERY_GROUPS
    .map(group => ({
      id: group.id,
      heading: group.heading,
      items: buckets[group.id]
        .sort((a, b) => a.order - b.order)
        .map(({ tile, fact }) => ({ tile, fact })),
    }))
    .filter(section => section.items.length > 0);
}

export type WelcomeElements = {
  root: HTMLElement;
  makeButton: HTMLButtonElement;
  moreDetails: HTMLDetailsElement;
  editHeroButton: HTMLButtonElement;
  openInput: HTMLInputElement;
  galleryGrid: HTMLElement;
};

export type WelcomeHandlers = {
  onPickTile: (tile: GalleryTileSpec) => void;
  onMakeYourOwn: () => void;
  onEditHero: () => void;
  onOpenFile: (file: File) => void;
  onVisibilityChange: (open: boolean) => void;
};

export class WelcomeView {
  private openState = false;
  private readonly elements: WelcomeElements;
  private readonly handlers: WelcomeHandlers;

  constructor(
    elements: WelcomeElements,
    tiles: readonly GalleryTileSpec[],
    handlers: WelcomeHandlers,
  ) {
    this.elements = elements;
    this.handlers = handlers;
    this.renderTiles(tiles);

    this.elements.makeButton.onclick = () => {
      this.setOpen(false);
      this.handlers.onMakeYourOwn();
    };
    this.elements.editHeroButton.onclick = () => {
      this.setOpen(false);
      this.handlers.onEditHero();
    };
    this.elements.openInput.onchange = () => {
      const file = this.elements.openInput.files?.[0];
      this.elements.openInput.value = '';
      if (!file) return;
      this.setOpen(false);
      this.handlers.onOpenFile(file);
    };
  }

  get isOpen(): boolean {
    return this.openState;
  }

  setOpen(open: boolean) {
    if (this.openState === open) return;
    this.openState = open;
    if (!open) this.elements.moreDetails.open = false;
    this.elements.root.hidden = !open;
    document.body.classList.toggle('welcome-open', open);
    this.handlers.onVisibilityChange(open);
  }

  private renderTiles(tiles: readonly GalleryTileSpec[]) {
    const groups = groupGalleryTiles(tiles);
    const sections = groups.map(group => {
      const section = document.createElement('section');
      section.className = 'gallery-group';
      section.dataset.group = group.id;

      const heading = document.createElement('h2');
      heading.className = 'gallery-group-heading';
      heading.textContent = group.heading;

      const grid = document.createElement('div');
      grid.className = 'gallery-group-grid';

      for (const { tile, fact } of group.items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gallery-tile';
        btn.dataset.slug = tile.slug;

        const img = document.createElement('img');
        img.src = assetUrl(tile.imageUrl);
        img.alt = tile.title;
        img.width = 640;
        img.height = 400;
        img.loading = 'lazy';
        img.decoding = 'async';

        const caption = document.createElement('span');
        caption.className = 'gallery-tile-title';
        caption.textContent = tile.title;

        btn.append(img, caption);
        if (tile.whatItDoes) {
          const desc = document.createElement('span');
          desc.className = 'gallery-tile-desc';
          desc.textContent = tile.whatItDoes;
          btn.append(desc);
        }
        if (fact) {
          const factsEl = document.createElement('span');
          factsEl.className = 'gallery-tile-facts';
          factsEl.textContent = formatGalleryFacts(fact);
          btn.append(factsEl);
        }
        btn.onclick = () => {
          this.setOpen(false);
          this.handlers.onPickTile(tile);
        };
        grid.append(btn);
      }

      section.append(heading, grid);
      return section;
    });

    this.elements.galleryGrid.replaceChildren(...sections);
  }
}
