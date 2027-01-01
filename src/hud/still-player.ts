// Turns a still circuit on and off: runs its show on a frame loop (30 fps cap on phones, zero frames when off),
// paints its lamps, screen and matrix, and plays its buzzer tone. One job: the still half of the Play button.
import type { Spec } from '../types.ts';
import { showBase, stillShow, type ShowFrame, type ShowParts } from './still-show.ts';
import { StillSound } from './still-sound.ts';
import type { Rendered } from './still-supply.ts';

export type StillHandlers = {
  getSpec: () => Spec;
  getBuilt: () => Rendered;
  getCircuitName: () => string;
  isPhone: () => boolean;
  onLights: (frame: ShowFrame) => void;
  onRestoreBuild: () => void;
  onStatusMessage: (text: string) => void;
};

const PHONE_FRAME_INTERVAL_MS = 32;

export class StillPlayer {
  private on = false;
  private rafId = 0;
  private startedMs = 0;
  private lastRenderMs = 0;
  private show: ShowParts | undefined;
  private reducedMotion = false;
  private readonly sound = new StillSound();

  constructor(private readonly handlers: StillHandlers) {
    document.addEventListener('visibilitychange', () => {
      if (!this.on) return;
      if (document.hidden) this.sound.pause();
      else this.sound.resume();
    });
  }

  get isOn(): boolean {
    return this.on;
  }

  /** Runs the show. With reduced motion the lights hold still and only the sound goes on. */
  switchOn(reducedMotion: boolean) {
    const spec = this.handlers.getSpec();
    if (!spec) return;
    const show = this.refresh();
    if (!show) return;
    this.on = true;
    this.reducedMotion = reducedMotion;
    this.startedMs = performance.now();
    this.lastRenderMs = 0;
    this.paint(this.startedMs);
    this.rafId = requestAnimationFrame(now => this.tick(now));
  }

  /** Stops at once: tone silent, lamps back to how the room looks. */
  switchOff() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.sound.silence();
    const wasOn = this.on;
    this.on = false;
    this.show = undefined;
    if (wasOn) this.handlers.onRestoreBuild();
  }

  /** A wire or part changed: the show follows the new wires. A circuit that can no longer light turns off with a reason. */
  circuitChanged() {
    if (!this.on) return;
    if (this.refresh()) this.paint(performance.now());
    else this.switchOff();
  }

  /** Reads the wires again and builds the show, or says in one sentence why nothing can light. */
  private refresh(): ShowParts | undefined {
    const spec = this.handlers.getSpec();
    const base = showBase(spec, this.handlers.getBuilt());
    if (base.off) {
      this.show = undefined;
      this.handlers.onStatusMessage(base.off);
      return undefined;
    }
    this.show = stillShow(spec, this.handlers.getCircuitName(), base);
    return this.show;
  }

  private tick(nowMs: number) {
    this.rafId = 0;
    if (!this.on || !this.show) return;
    const minFrameMs = this.handlers.isPhone() ? PHONE_FRAME_INTERVAL_MS : 0;
    if (nowMs - this.lastRenderMs >= minFrameMs) {
      this.lastRenderMs = nowMs;
      this.paint(nowMs);
    }
    this.rafId = requestAnimationFrame(next => this.tick(next));
  }

  private paint(nowMs: number) {
    const frame = this.show!.at((nowMs - this.startedMs) / 1000);
    this.handlers.onLights(this.reducedMotion ? this.show!.steady() : frame);
    this.sound.setTone(frame.tone);
  }
}
