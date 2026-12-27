/** Tiny WebAudio feedback: soft tones so people who look away still know what happened. */
export class Sound {
  #ctx: AudioContext | null = null;
  enabled = true;

  /** Must be called from a user gesture once. */
  unlock(): void {
    this.#ctx ??= new AudioContext();
    const ctx = this.#ctx;
    void ctx.resume().then(
      () => console.info(`[BreathKey] sound: ${ctx.state}, ${ctx.sampleRate} Hz`),
      (error: unknown) => console.warn("[BreathKey] sound could not start:", error),
    );
  }

  #tone(freq: number, durS: number, gain: number, type: OscillatorType = "sine", at = 0): void {
    const ctx = this.#ctx;
    if (!ctx || !this.enabled) return;
    // A context the system suspended (e.g. the output device changed) plays nothing: wake it up.
    if (ctx.state !== "running") {
      console.warn(`[BreathKey] sound was ${ctx.state} when a tone was due; resuming`);
      void ctx.resume();
    }
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + durS);
    osc.connect(g).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + durS + 0.02);
  }

  press(): void {
    this.#tone(660, 0.16, 0.12);
    this.#tone(990, 0.22, 0.09, "sine", 0.07);
  }

  cue(): void {
    this.#tone(440, 0.4, 0.1, "triangle");
  }

  step(): void {
    this.#tone(1800, 0.025, 0.012, "square");
  }

  done(): void {
    this.#tone(523, 0.18, 0.1);
    this.#tone(659, 0.18, 0.1, "sine", 0.12);
    this.#tone(784, 0.3, 0.1, "sine", 0.24);
  }

  warn(): void {
    this.#tone(220, 0.25, 0.09, "triangle");
  }
}
