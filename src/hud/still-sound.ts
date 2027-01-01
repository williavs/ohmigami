// One quiet buzzer tone for still circuits. WebAudio, one oscillator, started only by a button press.
const BUZZER_GAIN = 0.035;

export class StillSound {
  private context: AudioContext | undefined;
  private oscillator: OscillatorNode | undefined;
  private amp: GainNode | undefined;
  private playingHz = 0;
  private hidden = false;

  /** Sets the tone to `hz` (0 = silent). Nothing is created until a tone is asked for. */
  setTone(hz: number) {
    if (hz <= 0 || this.hidden) { this.silence(); return; }
    const context = (this.context ??= new AudioContext());
    if (!this.oscillator) {
      this.oscillator = context.createOscillator();
      this.amp = context.createGain();
      this.amp.gain.value = 0;
      this.oscillator.type = 'square';
      this.oscillator.connect(this.amp).connect(context.destination);
      this.oscillator.start();
    }
    this.amp!.gain.setTargetAtTime(BUZZER_GAIN, context.currentTime, 0.004);
    if (Math.abs(hz - this.playingHz) > 0.01) {
      this.oscillator.frequency.setValueAtTime(hz, context.currentTime);
      this.playingHz = hz;
    }
  }

  /** Stops the tone at once. */
  silence() {
    if (!this.oscillator || !this.amp) return;
    if (this.context && this.amp) this.amp.gain.setTargetAtTime(0, this.context.currentTime, 0.004);
  }

  /** The tone again after a pause (tab back in). */
  resume() {
    this.hidden = false;
  }

  /** The tab went away: stop at once and stay quiet until resume. */
  pause() {
    this.hidden = true;
    this.silence();
  }

  dispose() {
    this.oscillator?.stop();
    this.oscillator?.disconnect();
    this.amp?.disconnect();
    void this.context?.close();
    this.oscillator = undefined;
    this.amp = undefined;
    this.context = undefined;
    this.playingHz = 0;
  }
}