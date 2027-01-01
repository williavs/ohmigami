// Play mode controller: real RPM speed from datasheet reduction, soft start/stop ramp,
// pendulum swing on Ferris wheel gondolas, live speed knob, real circuit-closed LED lighting,
// 60 FPS desktop / 30 FPS phone, zero idle work, and reduced-motion support.
import {
  evaluateClosedCircuit,
  evaluateKineticPoseAt,
  isKineticSpec,
  stepGondolaPendulum,
  type ClosedCircuitState,
  type KineticPose,
} from '../kinetic/index.ts';
import type { Built, Spec } from '../types.ts';
import { StillPlayer } from './still-player.ts';
import type { ShowFrame } from './still-show.ts';

export type PlayElements = {
  playButton: HTMLButtonElement;
  speedWrap: HTMLElement;
  speedInput: HTMLInputElement;
  speedValueEl: HTMLElement;
};

export type PlayHandlers = {
  getSpec: () => Spec;
  /** The circuit's name, which picks a still circuit's own show. */
  getCircuitName?: () => string;
  /** Paints a still circuit's lamps, screen and matrix. */
  onStillLights?: (frame: ShowFrame) => void;
  getBuilt: () => Built;
  isPhone: () => boolean;
  onPoseFrame: (pose: KineticPose, closed: ClosedCircuitState) => void;
  onRestoreBuild: () => void;
  onStatusMessage: (text: string) => void;
};

type RunState = 'idle' | 'playing' | 'stopping';

const START_TAU_SEC = 0.28;
const STOP_TAU_SEC = 0.14;
const PHONE_FRAME_INTERVAL_MS = 32.0; // ~30 FPS on phone

const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class PlayController {
  private state: RunState = 'idle';
  private rafId = 0;
  private lastTickMs = 0;
  private lastRenderMs = 0;
  private angleRad = 0;
  private angularVelRadPerSec = 0;
  private gondolaSwingRad = 0;
  private gondolaSwingVel = 0;
  private servoCycleSec = 0;
  private cyclePhase01: number | undefined = undefined;
  private knobPercent = 85;
  /** The still circuits half: lights, screen and tone for a circuit that does not move. */
  readonly still: StillPlayer;

  constructor(
    private readonly elements: PlayElements,
    private readonly handlers: PlayHandlers,
  ) {
    this.elements.playButton.onclick = () => this.toggle();
    this.elements.speedInput.value = String(this.knobPercent);
    this.elements.speedInput.oninput = () => {
      this.knobPercent = Number(this.elements.speedInput.value);
      this.syncSpeedReadout();
      if (this.state === 'playing' && prefersReducedMotion()) {
        this.renderReducedMotionSnapshot();
      }
    };
    this.still = new StillPlayer({
      getSpec: handlers.getSpec,
      getBuilt: handlers.getBuilt,
      getCircuitName: handlers.getCircuitName ?? (() => ''),
      isPhone: handlers.isPhone,
      onLights: frame => handlers.onStillLights?.(frame),
      onRestoreBuild: handlers.onRestoreBuild,
      onStatusMessage: handlers.onStatusMessage,
    });
  }

  get isActive(): boolean {
    return this.state !== 'idle';
  }

  /** Syncs Play button and Speed knob visibility when the circuit or build result changes. */
  syncControls() {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    const hasKinetic = Boolean(spec && isKineticSpec(spec.kinetic) && built?.kinetic);

    this.elements.playButton.hidden = !spec;
    if (!hasKinetic) {
      this.elements.speedWrap.hidden = true;
      if (this.state !== 'idle') this.stopImmediately();
      if (this.still.isOn) this.still.circuitChanged();
      this.syncButtonAppearance();
      return;
    }

    const isServoDriven =
      spec.kinetic!.kind === 'servo-gate' ||
      spec.kinetic!.kind === 'rocket-pad' ||
      (spec.kinetic!.kind === 'radar' && spec.kinetic!.driveMode === 'servo');
    const hasSpeedKnob =
      !isServoDriven &&
      (spec.kinetic!.controlMode === 'pico-knob' || Boolean(spec.kinetic!.speedKnobPartId));
    this.elements.speedWrap.hidden = !hasSpeedKnob;
    this.syncButtonAppearance();
    this.syncSpeedReadout();

    // If dragging occurred while playing, immediately re-project moving bodies on the updated circuit!
    if (this.state !== 'idle') {
      this.applyCurrentPose();
    }
  }

  toggle() {
    if (this.still.isOn) {
      this.still.switchOff();
    } else if (this.stillCircuit()) {
      this.still.switchOn(prefersReducedMotion());
    } else if (this.state === 'playing') {
      this.requestSoftStop();
    } else {
      this.start();
    }
    this.syncButtonAppearance();
  }

  /** True when the Play button runs the still show rather than a moving sculpture. */
  stillCircuit(): boolean {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    return Boolean(spec) && !(isKineticSpec(spec.kinetic) && built?.kinetic);
  }

  start() {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    if (!isKineticSpec(spec?.kinetic) || !built?.kinetic) return;

    this.state = 'playing';
    this.syncButtonAppearance();
    this.syncSpeedReadout();

    if (spec.kinetic.kind === 'servo-gate' && this.servoCycleSec === 0) {
      this.angleRad = (spec.kinetic.openAngleDeg * Math.PI) / 180;
    } else if (spec.kinetic.kind === 'radar' && spec.kinetic.driveMode === 'servo' && this.servoCycleSec === 0) {
      this.angleRad = -(spec.kinetic.sweepHalfAngleDeg * Math.PI) / 180;
    } else if (spec.kinetic.kind === 'rocket-pad' && this.servoCycleSec === 0) {
      this.angleRad = 0;
      this.cyclePhase01 = 0;
    }

    if (prefersReducedMotion()) {
      this.angleRad = spec.kinetic.kind === 'servo-gate'
        ? (spec.kinetic.closedAngleDeg * Math.PI) / 180
        : spec.kinetic.kind === 'rocket-pad'
          ? -(spec.kinetic.swingAngleDeg * Math.PI) / 180
          : (18 * Math.PI) / 180;
      this.cyclePhase01 = spec.kinetic.kind === 'rocket-pad' ? 0.6 : undefined;
      this.gondolaSwingRad = 0;
      this.renderReducedMotionSnapshot();
      this.handlers.onStatusMessage('Reduced motion is on: showing lit circuit state without continuous movement.');
      return;
    }

    this.lastTickMs = performance.now();
    this.lastRenderMs = 0;
    if (!this.rafId) {
      this.rafId = requestAnimationFrame(now => this.tick(now));
    }
  }

  requestSoftStop() {
    if (this.state === 'idle') return;
    if (prefersReducedMotion()) {
      this.stopImmediately();
      return;
    }
    this.state = 'stopping';
    this.syncButtonAppearance();
    if (!this.rafId) {
      this.lastTickMs = performance.now();
      this.rafId = requestAnimationFrame(now => this.tick(now));
    }
  }

  /** Immediately cancels animation and restores exact Build mode (used on circuit switch or Undo/Redo). */
  stopImmediately() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.still?.isOn) this.still.switchOff();
    const wasActive = this.state !== 'idle';
    this.state = 'idle';
    this.angleRad = 0;
    this.angularVelRadPerSec = 0;
    this.gondolaSwingRad = 0;
    this.gondolaSwingVel = 0;
    this.servoCycleSec = 0;
    this.cyclePhase01 = undefined;
    this.syncButtonAppearance();
    if (wasActive) {
      this.handlers.onRestoreBuild();
    }
  }

  /** Computes effective PWM duty (0..1) from the speed knob position. */
  currentPwmDuty(): number {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    if (!isKineticSpec(spec?.kinetic) || !built?.kinetic) return 1.0;
    if (
      spec.kinetic.kind === 'servo-gate' ||
      spec.kinetic.kind === 'rocket-pad' ||
      (spec.kinetic.kind === 'radar' && spec.kinetic.driveMode === 'servo')
    ) return 1.0;
    if (spec.kinetic.controlMode !== 'pico-knob' && !spec.kinetic.speedKnobPartId) {
      return 1.0;
    }
    if (this.knobPercent <= 8) return 0; // deadband off at far left of knob
    const minDuty = built.kinetic.drive.minPwmDuty;
    const t = (this.knobPercent - 8) / 92;
    return minDuty + (1 - minDuty) * t;
  }

  /** Computes current target RPM / strokes-per-minute based on datasheet reduction and knob duty. */
  targetOutputRpm(): number {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    if (!isKineticSpec(spec?.kinetic) || !built?.kinetic) return 0;
    const drive = built.kinetic.drive;
    const duty = this.currentPwmDuty();
    if (duty <= 0) return 0;
    if (
      spec.kinetic.kind === 'servo-gate' ||
      spec.kinetic.kind === 'rocket-pad' ||
      (spec.kinetic.kind === 'radar' && spec.kinetic.driveMode === 'servo')
    ) return drive.outputRpm;
    if (spec.kinetic.controlMode !== 'pico-knob' && !spec.kinetic.speedKnobPartId) {
      return drive.outputRpm;
    }
    const minDuty = drive.minPwmDuty;
    if (duty < minDuty - 1e-3) return 0;
    const frac = (duty - minDuty) / Math.max(1e-3, 1 - minDuty);
    return drive.outputRpmMinWithKnob + (drive.outputRpm - drive.outputRpmMinWithKnob) * frac;
  }

  /** Programmatic step for headless testing / frame capture at exact time `dtSec`. */
  stepBySeconds(dtSec: number) {
    this.advancePhysics(dtSec);
    this.applyCurrentPose();
  }

  private renderReducedMotionSnapshot() {
    this.applyCurrentPose();
  }

  private advancePhysics(dtSec: number) {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    if (!isKineticSpec(spec?.kinetic) || !built?.kinetic) return;

    const poseCheck = evaluateKineticPoseAt(spec, spec.kinetic, this.angleRad, this.gondolaSwingRad, true);
    const closed = evaluateClosedCircuit(spec, built, spec.kinetic, poseCheck, {
      switchClosed: true,
      pwmDuty: this.currentPwmDuty(),
    });

    if (spec.kinetic.kind === 'rocket-pad') {
      const retractRad = -(spec.kinetic.swingAngleDeg * Math.PI) / 180;
      const sweepRateRadPerSec = (60 * Math.PI) / 180;
      const periodSec = 6.4;
      if (this.state === 'stopping' || !closed.motorPowered) {
        const diff = -this.angleRad;
        const step = Math.sign(diff) * Math.min(Math.abs(diff), sweepRateRadPerSec * dtSec);
        this.angleRad += step;
        this.angularVelRadPerSec = Math.abs(diff) > 0.005 ? sweepRateRadPerSec : 0;
        this.cyclePhase01 = 0;
      } else {
        // 6.4s loop: 0..2.0s countdown (T-3, T-2), 2.0..2.9s T-1 + arms swing clear,
        // 2.9..5.2s warm engine ignition (display only, does not fly), 5.2..6.4s stand-down & dock
        this.servoCycleSec = (this.servoCycleSec + dtSec) % periodSec;
        const t = this.servoCycleSec;
        this.cyclePhase01 = t / periodSec;
        if (t < 2.0) {
          this.angleRad = 0;
        } else if (t < 2.95) {
          const u = (t - 2.0) / 0.95;
          const smooth = u * u * (3 - 2 * u);
          this.angleRad = retractRad * smooth;
        } else if (t < 5.25) {
          this.angleRad = retractRad;
        } else {
          const u = (t - 5.25) / (periodSec - 5.25);
          const smooth = u * u * (3 - 2 * u);
          this.angleRad = retractRad * (1 - smooth);
        }
        this.angularVelRadPerSec = 1.0;
      }
      this.gondolaSwingRad = 0;
      this.gondolaSwingVel = 0;
      return;
    }

    if (spec.kinetic.kind === 'radar' && spec.kinetic.driveMode === 'servo') {
      const halfRad = (spec.kinetic.sweepHalfAngleDeg * Math.PI) / 180;
      const sweepRateRadPerSec = (60 * Math.PI) / 180;
      if (this.state === 'stopping' || !closed.motorPowered) {
        const diff = -this.angleRad;
        const step = Math.sign(diff) * Math.min(Math.abs(diff), sweepRateRadPerSec * dtSec);
        this.angleRad += step;
        this.angularVelRadPerSec = Math.abs(diff) > 0.005 ? sweepRateRadPerSec : 0;
      } else {
        const sweepDur = (2 * halfRad) / sweepRateRadPerSec;
        const dwell = 0.45;
        const period = 2 * sweepDur + 2 * dwell;
        this.servoCycleSec = (this.servoCycleSec + dtSec) % period;
        const t = this.servoCycleSec;
        if (t < sweepDur) {
          const u = t / sweepDur;
          const smooth = u * u * (3 - 2 * u);
          this.angleRad = -halfRad + 2 * halfRad * smooth;
        } else if (t < sweepDur + dwell) {
          this.angleRad = halfRad;
        } else if (t < 2 * sweepDur + dwell) {
          const u = (t - sweepDur - dwell) / sweepDur;
          const smooth = u * u * (3 - 2 * u);
          this.angleRad = halfRad - 2 * halfRad * smooth;
        } else {
          this.angleRad = -halfRad;
        }
        this.angularVelRadPerSec = 1.0;
      }
      this.gondolaSwingRad = 0;
      this.gondolaSwingVel = 0;
      return;
    }

    if (spec.kinetic.kind === 'servo-gate') {
      const openRad = (spec.kinetic.openAngleDeg * Math.PI) / 180;
      const closedRad = (spec.kinetic.closedAngleDeg * Math.PI) / 180;
      const sweepRateRadPerSec = (60 * Math.PI) / 180; // 60 deg/s under load
      if (this.state === 'stopping' || !closed.motorPowered) {
        const diff = openRad - this.angleRad;
        const step = Math.sign(diff) * Math.min(Math.abs(diff), sweepRateRadPerSec * dtSec);
        this.angleRad += step;
        this.angularVelRadPerSec = Math.abs(diff) > 0.005 ? sweepRateRadPerSec : 0;
      } else {
        // Cycle: 0.6s sweep down -> 0.9s closed dwell -> 0.6s sweep up -> 0.7s open dwell (total 2.8s)
        const sweepDur = Math.abs(openRad - closedRad) / sweepRateRadPerSec;
        const holdClosed = 0.9;
        const holdOpen = 0.7;
        const period = 2 * sweepDur + holdClosed + holdOpen;
        this.servoCycleSec = (this.servoCycleSec + dtSec) % period;
        const t = this.servoCycleSec;
        if (t < sweepDur) {
          const u = t / sweepDur;
          const smooth = u * u * (3 - 2 * u);
          this.angleRad = openRad + (closedRad - openRad) * smooth;
        } else if (t < sweepDur + holdClosed) {
          this.angleRad = closedRad;
        } else if (t < 2 * sweepDur + holdClosed) {
          const u = (t - sweepDur - holdClosed) / sweepDur;
          const smooth = u * u * (3 - 2 * u);
          this.angleRad = closedRad + (openRad - closedRad) * smooth;
        } else {
          this.angleRad = openRad;
        }
        this.angularVelRadPerSec = 1.0;
      }
      this.gondolaSwingRad = 0;
      this.gondolaSwingVel = 0;
      return;
    }

    const targetRpm = this.state === 'playing' && closed.motorPowered ? this.targetOutputRpm() : 0;
    const targetOmega = (targetRpm * 2 * Math.PI) / 60;
    const tau = this.state === 'stopping' || !closed.motorPowered ? STOP_TAU_SEC : START_TAU_SEC;

    const prevOmega = this.angularVelRadPerSec;
    const blend = 1 - Math.exp(-dtSec / tau);
    this.angularVelRadPerSec += (targetOmega - this.angularVelRadPerSec) * blend;
    const alpha = dtSec > 1e-5 ? (this.angularVelRadPerSec - prevOmega) / dtSec : 0;

    this.angleRad = (this.angleRad + this.angularVelRadPerSec * dtSec) % (2 * Math.PI);

    if (spec.kinetic.kind === 'ferris-wheel') {
      const radius = spec.kinetic.wheelDiameterMm * 0.5;
      const drop = Math.max(10, Math.min(15, radius * 0.23));
      const next = stepGondolaPendulum(
        this.gondolaSwingRad,
        this.gondolaSwingVel,
        alpha,
        radius - 2.2,
        drop,
        dtSec,
      );
      this.gondolaSwingRad = next.swingRad;
      this.gondolaSwingVel = next.swingVelRadPerSec;
    } else {
      this.gondolaSwingRad = 0;
      this.gondolaSwingVel = 0;
    }
  }

  private applyCurrentPose() {
    const spec = this.handlers.getSpec();
    const built = this.handlers.getBuilt();
    if (!isKineticSpec(spec?.kinetic) || !built?.kinetic) return;

    const draftPose = evaluateKineticPoseAt(spec, spec.kinetic, this.angleRad, this.gondolaSwingRad, true);
    const closed = evaluateClosedCircuit(spec, built, spec.kinetic, draftPose, {
      switchClosed: this.state === 'playing',
      pwmDuty: this.currentPwmDuty(),
      ...(this.cyclePhase01 !== undefined ? { cyclePhase01: this.cyclePhase01 } : {}),
    });
    const anyLit = closed.litPartIds.size > 0 || closed.litRimLedIds.size > 0;
    const finalPose: KineticPose = { ...draftPose, circuitClosed: anyLit || closed.motorPowered };
    this.handlers.onPoseFrame(finalPose, closed);
  }

  private tick(nowMs: number) {
    this.rafId = 0;
    if (this.state === 'idle') return;

    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - this.lastTickMs) / 1000));
    this.lastTickMs = nowMs;
    this.advancePhysics(dtSec);

    if (
      this.state === 'stopping' &&
      Math.abs(this.angularVelRadPerSec) < 0.015 &&
      Math.abs(this.gondolaSwingRad) < 0.008 &&
      Math.abs(this.gondolaSwingVel) < 0.015
    ) {
      this.stopImmediately();
      return;
    }

    const minFrameMs = this.handlers.isPhone() ? PHONE_FRAME_INTERVAL_MS : 0;
    if (nowMs - this.lastRenderMs >= minFrameMs) {
      this.lastRenderMs = nowMs;
      this.applyCurrentPose();
    }

    this.rafId = requestAnimationFrame(next => this.tick(next));
  }

  private syncButtonAppearance() {
    const btn = this.elements.playButton;
    if (this.stillCircuit()) {
      const active = this.still.isOn;
      btn.textContent = active ? 'Turn off' : 'Turn on';
      btn.title = active ? 'Turn this circuit off' : 'Turn this circuit on';
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('playing', active);
      return;
    }
    const active = this.state === 'playing';
    btn.textContent = active ? 'Stop' : 'Play';
    btn.title = 'Turn on Play mode to watch the sculpture move';
    btn.setAttribute('aria-pressed', String(active));
    btn.classList.toggle('playing', active);
  }

  private syncSpeedReadout() {
    const spec = this.handlers.getSpec();
    if (!isKineticSpec(spec?.kinetic)) return;
    const rpm = this.targetOutputRpm();
    const isServoUnit =
      spec.kinetic.kind === 'servo-gate' ||
      spec.kinetic.kind === 'rocket-pad' ||
      (spec.kinetic.kind === 'radar' && spec.kinetic.driveMode === 'servo');
    const unit = spec.kinetic.kind === 'oil-rig' ? 'spm' : spec.kinetic.kind === 'flapping-bird' ? 'fpm' : isServoUnit ? 'deg/s' : 'RPM';
    this.elements.speedValueEl.textContent = rpm <= 0.05 ? 'Off' : `${rpm.toFixed(1)} ${unit}`;
  }
}
