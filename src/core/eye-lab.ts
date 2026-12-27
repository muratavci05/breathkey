import { EyeSwitch } from "./eye-switch.ts";

export const EYE_LAB_CUES = 6;
const QUIET_MS = 5000;
const CUE_MS = 4000;
const REST_MS = 3000;
const FINAL_MS = 7000;
const MIN_COVERAGE = 0.75;

export type EyeLabPhase = "quiet" | "cue" | "rest" | "done";
export const isMeasurableCue = (cue: EyeLabCue): boolean => cue.observedMs >= CUE_MS * MIN_COVERAGE;

export interface EyeLabCue {
  number: number;
  atMs: number;
  observedMs: number;
  presses: number[];
}

/** A guided eye-switch diagnostic. Its selection detector is the same one used by the keyboard. */
export class EyeLab {
  readonly #detector: EyeSwitch;
  readonly #cues: EyeLabCue[] = [];
  #phase: EyeLabPhase = "quiet";
  #phaseAt: number;
  #duration = QUIET_MS;
  #observed = 0;
  #quietObserved = 0;
  #quietPresses = 0;
  #lastSample = -Infinity;
  #lastGood: number | null = null;

  constructor(nowMs: number, holdMs: number) {
    this.#detector = new EyeSwitch({ holdMs });
    this.#phaseAt = nowMs;
  }

  get phase(): EyeLabPhase { return this.#phase; }
  get cueNumber(): number { return this.#cues.length; }
  get cues(): readonly EyeLabCue[] { return this.#cues; }
  fraction(nowMs: number): number { return Math.min(1, Math.max(0, (nowMs - this.#phaseAt) / this.#duration)); }

  /** Called on the presentation clock, so a delayed UI never skips an unseen cue. */
  tick(nowMs: number): void {
    if (this.#phase === "done" || nowMs - this.#phaseAt < this.#duration) return;
    if (this.#phase === "cue") {
      this.#phase = "rest";
      this.#duration = this.#cues.length === EYE_LAB_CUES ? FINAL_MS : REST_MS;
    } else if (this.#cues.length < EYE_LAB_CUES) {
      this.#phase = "cue";
      this.#duration = CUE_MS;
      this.#cues.push({ number: this.#cues.length + 1, atMs: nowMs, observedMs: 0, presses: [] });
    } else {
      this.#phase = "done";
      this.#duration = 1;
    }
    this.#phaseAt = nowMs;
    this.#lastGood = null;
    if (this.#phase === "done") this.#detector.reset();
  }

  interrupt(): void {
    this.#detector.reset();
    this.#lastGood = null;
  }

  /** Returns true only for a deliberate, continuous closure on usable frames. */
  push(sampleMs: number, closed: boolean | null, valid: boolean): boolean {
    if (this.#phase === "done" || !Number.isFinite(sampleMs) || sampleMs <= this.#lastSample) return false;
    this.#lastSample = sampleMs;
    if (sampleMs < this.#phaseAt || sampleMs >= this.#phaseAt + this.#duration || !valid || closed === null) {
      this.interrupt();
      return false;
    }
    const cue = this.#phase === "cue" ? this.#cues.at(-1) : undefined;
    if (this.#lastGood !== null && sampleMs - this.#lastGood <= this.#detector.opts.maxGapMs) {
      const dt = sampleMs - this.#lastGood;
      this.#observed += dt;
      if (cue) cue.observedMs += dt;
      else this.#quietObserved += dt;
    }
    this.#lastGood = sampleMs;
    const press = this.#detector.push(sampleMs, closed);
    if (!press) return false;
    const target = this.#cues.find((entry) => press.onsetMs >= entry.atMs && press.onsetMs < entry.atMs + CUE_MS);
    if (target) target.presses.push(press.atMs - target.atMs);
    else this.#quietPresses++;
    return true;
  }

  get report() {
    const measurable = this.#cues.filter(isMeasurableCue);
    const latencies = measurable.flatMap((cue) => cue.presses.slice(0, 1)).sort((a, b) => a - b);
    const middle = Math.floor(latencies.length / 2);
    const median = latencies.length === 0 ? null : ((latencies[middle] ?? 0) + (latencies[Math.floor((latencies.length - 1) / 2)] ?? 0)) / 2;
    return {
      completed: this.#phase === "done",
      presented: this.#cues.length,
      measurable: measurable.length,
      hits: latencies.length,
      extraPresses: this.#cues.reduce((sum, cue) => sum + Math.max(0, cue.presses.length - 1), 0),
      quietPresses: this.#quietPresses,
      quietObservedMs: this.#quietObserved,
      observedMs: this.#observed,
      medianLatencyMs: median,
    };
  }
}
