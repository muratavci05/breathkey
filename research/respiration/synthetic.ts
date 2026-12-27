import { gaussian, mulberry32 } from "./dsp.ts";
import type { TraceSample } from "./types.ts";

export interface SyntheticOptions {
  seed: number;
  /** Samples per second. */
  fs: number;
  /** Resting breathing period (seconds) and amplitude (signal units). */
  restPeriodS: number;
  restAmp: number;
  /** Relative jitter of the resting period, 0..1. */
  periodJitter: number;
  /** Gaussian measurement noise (standard deviation). */
  noiseSd: number;
  /** Slow baseline drift amplitude and frequency (Hz). */
  driftAmp: number;
  driftHz: number;
  /** Deliberate deep breath shape. */
  deepAmp: number;
  deepDurS: number;
  /** +1: a deep breath moves the trace up, -1: down. */
  polarity: 1 | -1;
  /** Constant offset of the whole trace. */
  offset: number;
}

export const DEFAULT_SYNTHETIC: SyntheticOptions = {
  seed: 1,
  fs: 15,
  restPeriodS: 4.5,
  restAmp: 1,
  periodJitter: 0.15,
  noiseSd: 0.06,
  driftAmp: 0.4,
  driftHz: 0.011,
  deepAmp: 3.4,
  deepDurS: 2.8,
  polarity: 1,
  offset: 120,
};

/**
 * Deterministic, incremental breathing-trace generator used by tests and by the
 * on-screen simulator. It models what the detector must cope with: a resting
 * oscillation with jittery period, sensor noise, slow baseline drift and
 * occasional deliberate deep breaths.
 */
export class SyntheticBreath {
  readonly opts: SyntheticOptions;
  readonly #rand: () => number;
  #t = 0;
  #phase = 0;
  #deepStart: number[] = [];

  constructor(opts: Partial<SyntheticOptions> = {}) {
    this.opts = { ...DEFAULT_SYNTHETIC, ...opts };
    this.#rand = mulberry32(this.opts.seed);
  }

  /** Time of the next sample, seconds. */
  get timeS(): number {
    return this.#t;
  }

  /** Schedule a deliberate deep breath starting at absolute time `atS` (default: now). */
  injectDeepBreath(atS: number = this.#t): void {
    this.#deepStart.push(atS);
  }

  /** Advance by one sample interval and return the sample. */
  next(): TraceSample {
    const o = this.opts;
    const dt = 1 / o.fs;
    // Phase accumulator: the instantaneous period wanders, the oscillation never chirps.
    const period = o.restPeriodS * (1 + o.periodJitter * Math.sin(this.#t * 0.37));
    this.#phase += (2 * Math.PI * dt) / period;
    let v = o.restAmp * Math.sin(this.#phase);
    v += o.driftAmp * Math.sin(2 * Math.PI * o.driftHz * this.#t);
    v += o.noiseSd * gaussian(this.#rand);
    for (const start of this.#deepStart) {
      const x = this.#t - start;
      if (x >= 0 && x <= o.deepDurS) v += o.deepAmp * 0.5 * (1 - Math.cos((2 * Math.PI * x) / o.deepDurS));
    }
    this.#deepStart = this.#deepStart.filter((s) => this.#t - s <= o.deepDurS);
    const sample: TraceSample = { tUs: Math.round(this.#t * 1e6), value: o.offset + o.polarity * v };
    this.#t += dt;
    return sample;
  }

  /** Generate `seconds` of signal with deep breaths at the given absolute times. */
  static run(seconds: number, deepAtS: readonly number[], opts: Partial<SyntheticOptions> = {}): TraceSample[] {
    const gen = new SyntheticBreath(opts);
    for (const t of deepAtS) gen.injectDeepBreath(t);
    const out: TraceSample[] = [];
    const n = Math.round(seconds * gen.opts.fs);
    for (let i = 0; i < n; i++) out.push(gen.next());
    return out;
  }
}
