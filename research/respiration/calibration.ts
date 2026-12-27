import { TimeEma, median, percentile } from "./dsp.ts";
import { DEFAULT_SWITCH_CONFIG, type BreathSwitchConfig } from "./breath-switch.ts";

export type CalibrationFailure =
  | "too-little-data"
  | "no-signal"
  | "no-deep-breaths"
  | "low-separation";

export type CalibrationResult =
  | {
      ok: true;
      polarity: 1 | -1;
      threshold: number;
      restPeak: number;
      deepPeak: number;
      /** worst-case deep breath / resting peak: how clearly a deliberate breath stands out. */
      separation: number;
      events: number;
    }
  | { ok: false; reason: CalibrationFailure; detail: string };

interface Point {
  t: number;
  s: number;
}

export interface CalibratorOptions {
  smoothTauS: number;
  /** Seconds of resting breathing required. */
  restSeconds: number;
  /** Deep breaths required. */
  deepTarget: number;
  /** Minimum separation between deep and resting peaks. */
  minSeparation: number;
}

const DEFAULTS: CalibratorOptions = {
  smoothTauS: DEFAULT_SWITCH_CONFIG.smoothTauS,
  restSeconds: 15,
  deepTarget: 3,
  minSeparation: 1.4,
};

/** Two-phase calibration: quiet breathing, then deliberate deep breaths. */
export class Calibrator {
  readonly opts: CalibratorOptions;
  readonly #smooth: TimeEma;
  #phase: "idle" | "rest" | "deep" = "idle";
  #rest: Point[] = [];
  #deep: Point[] = [];
  #lastT: number | null = null;
  #restMedian = 0;
  #restPeak = 0;

  constructor(opts: Partial<CalibratorOptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.#smooth = new TimeEma(this.opts.smoothTauS);
  }

  get phase(): "idle" | "rest" | "deep" {
    return this.#phase;
  }

  begin(phase: "rest" | "deep"): void {
    this.#phase = phase;
    this.#lastT = null;
    this.#smooth.reset();
    if (phase === "rest") this.#rest = [];
    else this.#deep = [];
  }

  push(tUs: number, value: number): void {
    if (this.#phase === "idle" || !Number.isFinite(value)) return;
    if (this.#lastT !== null && tUs <= this.#lastT) return;
    const dt = this.#lastT === null ? 0 : (tUs - this.#lastT) / 1e6;
    this.#lastT = tUs;
    const s = this.#smooth.update(value, dt);
    (this.#phase === "rest" ? this.#rest : this.#deep).push({ t: tUs / 1e6, s });
  }

  /** Seconds captured so far in the current phase. */
  elapsedS(): number {
    const arr = this.#phase === "rest" ? this.#rest : this.#deep;
    const first = arr[0];
    const last = arr[arr.length - 1];
    return first && last ? last.t - first.t : 0;
  }

  /** Close the rest phase. Returns a failure or null on success. */
  endRest(): Extract<CalibrationResult, { ok: false }> | null {
    this.#phase = "idle";
    if (this.#rest.length < 20 || this.#spanS(this.#rest) < this.opts.restSeconds * 0.6) {
      return { ok: false, reason: "too-little-data", detail: `${this.#rest.length} samples` };
    }
    const values = this.#rest.map((p) => p.s);
    this.#restMedian = median(values);
    this.#restPeak = percentile(
      values.map((v) => Math.abs(v - this.#restMedian)),
      0.99,
    );
    if (!(this.#restPeak > 1e-9)) return { ok: false, reason: "no-signal", detail: "flat trace" };
    return null;
  }

  /** Deliberate excursions found so far in the deep phase (for a live counter). */
  deepEvents(): number {
    if (this.#restPeak <= 0) return 0;
    const best = this.#bestPolarity();
    return best ? best.peaks.length : 0;
  }

  /** Close the deep phase and compute the final result. */
  finish(): CalibrationResult {
    this.#phase = "idle";
    if (!(this.#restPeak > 0)) return { ok: false, reason: "too-little-data", detail: "rest phase missing" };
    if (this.#deep.length < 10) return { ok: false, reason: "too-little-data", detail: `${this.#deep.length} samples` };
    const best = this.#bestPolarity();
    if (!best || best.peaks.length < this.opts.deepTarget) {
      return {
        ok: false,
        reason: "no-deep-breaths",
        detail: `${best?.peaks.length ?? 0} of ${this.opts.deepTarget}`,
      };
    }
    // A deep breath rides on top of the resting cycle: one that lands on a crest of the resting
    // wave reaches much higher than one that lands on a trough. Plan for the worst case so
    // a breath at an unlucky moment still counts.
    const deepPeak = Math.min(Math.min(...best.peaks), median(best.peaks) - this.#restPeak);
    const separation = deepPeak / this.#restPeak;
    if (separation < this.opts.minSeparation) {
      return { ok: false, reason: "low-separation", detail: `separation ${separation.toFixed(2)}` };
    }
    const threshold = Math.max(1.3 * this.#restPeak, this.#restPeak + 0.4 * (deepPeak - this.#restPeak));
    return {
      ok: true,
      polarity: best.polarity,
      threshold,
      restPeak: this.#restPeak,
      deepPeak,
      separation,
      events: best.peaks.length,
    };
  }

  #spanS(arr: Point[]): number {
    const first = arr[0];
    const last = arr[arr.length - 1];
    return first && last ? last.t - first.t : 0;
  }

  /** Find sustained excursions beyond 1.5x resting peak on each side; keep the stronger side. */
  #bestPolarity(): { polarity: 1 | -1; peaks: number[] } | null {
    if (this.#deep.length < 5) return null;
    const gate = 1.5 * this.#restPeak;
    let best: { polarity: 1 | -1; peaks: number[]; score: number } | null = null;
    for (const polarity of [1, -1] as const) {
      const peaks: number[] = [];
      let start = -1;
      let peak = 0;
      for (let i = 0; i < this.#deep.length; i++) {
        const p = this.#deep[i] as Point;
        const dev = polarity * (p.s - this.#restMedian);
        if (dev > gate) {
          if (start < 0) {
            start = i;
            peak = dev;
          } else if (dev > peak) peak = dev;
        } else if (start >= 0) {
          const first = this.#deep[start] as Point;
          const prev = this.#deep[i - 1] as Point;
          if (prev.t - first.t >= 0.3) peaks.push(peak);
          start = -1;
        }
      }
      const score = peaks.length ? median(peaks) * Math.min(peaks.length, 3) : 0;
      if (peaks.length > 0 && (!best || score > best.score)) best = { polarity, peaks, score };
    }
    return best ? { polarity: best.polarity, peaks: best.peaks } : null;
  }

  /** Build a detector config from a successful result. */
  static toConfig(result: Extract<CalibrationResult, { ok: true }>): Pick<BreathSwitchConfig, "polarity" | "threshold"> {
    return { polarity: result.polarity, threshold: result.threshold };
  }
}

export type TimingResult =
  | { ok: true; latencyMs: number; spreadMs: number; samples: number }
  | { ok: false; reason: "too-few-responses" | "inconsistent"; detail: string };

/**
 * Measures the person's end-to-end latency: from a cue (a highlight lighting up)
 * to the detector recognising their breath. Includes their reaction time, the
 * length of their breath, the detector's apex delay and the camera pipeline.
 */
export class TimingCalibrator {
  readonly #latencies: number[] = [];
  #cueMs: number | null = null;
  readonly #maxWaitMs: number;

  constructor(maxWaitMs = 6000) {
    this.#maxWaitMs = maxWaitMs;
  }

  get responses(): number {
    return this.#latencies.length;
  }

  cue(nowMs: number): void {
    this.#cueMs = nowMs;
  }

  /** Call when the switch fires. Returns the measured latency if it answered a cue. */
  fire(nowMs: number): number | null {
    if (this.#cueMs === null) return null;
    const lat = nowMs - this.#cueMs;
    this.#cueMs = null;
    if (lat < 0 || lat > this.#maxWaitMs) return null;
    this.#latencies.push(lat);
    return lat;
  }

  result(minResponses = 3): TimingResult {
    if (this.#latencies.length < minResponses) {
      return { ok: false, reason: "too-few-responses", detail: `${this.#latencies.length} of ${minResponses}` };
    }
    const med = median(this.#latencies);
    const spread = percentile(this.#latencies, 0.9) - percentile(this.#latencies, 0.1);
    if (spread > 2500) return { ok: false, reason: "inconsistent", detail: `spread ${Math.round(spread)} ms` };
    return { ok: true, latencyMs: med, spreadMs: spread, samples: this.#latencies.length };
  }
}
