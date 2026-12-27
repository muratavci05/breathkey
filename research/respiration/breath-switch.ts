import { TimeEma } from "./dsp.ts";
import type { SwitchEvent, SwitchSnapshot, SwitchState } from "./types.ts";

export interface BreathSwitchConfig {
  /** +1 if a deliberate breath moves the trace up, -1 if down (found by calibration). */
  polarity: 1 | -1;
  /** Deviation (signal units, polarity-corrected) a deliberate breath must exceed. */
  threshold: number;
  /** Noise smoothing time constant. */
  smoothTauS: number;
  /** Slow baseline tracking time constant. */
  baselineTauS: number;
  /** Deviation must stay above threshold at least this long (rejects spikes). */
  minAboveS: number;
  /** Fire once deviation has fallen this fraction below the gesture's peak. */
  fallFraction: number;
  /** Fire anyway after being held above threshold this long. */
  maxHoldS: number;
  /** Minimum time between two presses. */
  refractoryS: number;
  /** After a press the deviation must drop below `rearmFraction * threshold`. */
  rearmFraction: number;
  /** Quiet time after start, resume or a sample gap before presses are allowed. */
  settleS: number;
  /** A gesture longer than this is treated as drift and discarded. */
  maxGestureS: number;
  /** A gap between samples longer than this re-seeds the filters. */
  gapS: number;
}

export const DEFAULT_SWITCH_CONFIG: BreathSwitchConfig = {
  polarity: 1,
  threshold: 1,
  smoothTauS: 0.12,
  baselineTauS: 6,
  minAboveS: 0.3,
  fallFraction: 0.12,
  maxHoldS: 1.6,
  refractoryS: 1.6,
  rearmFraction: 0.5,
  settleS: 1.5,
  maxGestureS: 5,
  gapS: 1.5,
};

/**
 * Turns a breathing movement trace into discrete "select" presses.
 *
 * A deliberate deep breath is a large, slow excursion from the person's own
 * slowly moving baseline. The detector fires near the *apex* of that excursion
 * (not after it ends) so feedback is immediate, and is deliberately
 * conservative: spikes, drift, ordinary breathing and sample gaps never fire.
 */
export class BreathSwitch {
  #cfg: BreathSwitchConfig;
  readonly #smooth: TimeEma;
  readonly #base: TimeEma;
  #state: SwitchState = "settling";
  #lastT: number | null = null;
  #settleUntil = 0;
  #gateOpen = true;
  #dev = 0;
  #tAbove = 0;
  #peak = 0;
  #tFire = 0;

  constructor(cfg: Partial<BreathSwitchConfig> = {}) {
    this.#cfg = { ...DEFAULT_SWITCH_CONFIG, ...cfg };
    this.#smooth = new TimeEma(this.#cfg.smoothTauS);
    this.#base = new TimeEma(this.#cfg.baselineTauS);
  }

  get config(): Readonly<BreathSwitchConfig> {
    return this.#cfg;
  }

  /** Apply new calibration values without losing the current baseline. */
  configure(patch: Partial<BreathSwitchConfig>): void {
    this.#cfg = { ...this.#cfg, ...patch };
  }

  snapshot(): SwitchSnapshot {
    const thr = this.#cfg.threshold;
    return { state: this.#state, deviation: this.#dev, threshold: thr, level: thr > 0 ? this.#dev / thr : 0 };
  }

  /** Open/close the safety gate. Closing suspends; opening starts a settle period. */
  setGate(open: boolean): void {
    if (open === this.#gateOpen) return;
    this.#gateOpen = open;
    if (!open) {
      this.#state = "suspended";
    } else {
      this.#reseed();
    }
  }

  #reseed(): void {
    this.#smooth.reset();
    this.#base.reset();
    this.#dev = 0;
    this.#state = "settling";
    this.#settleUntil = Number.NaN; // set on the next sample
  }

  /** Feed one trace sample. Returns an event when a deliberate breath is recognised. */
  push(tUs: number, value: number): SwitchEvent | null {
    if (!Number.isFinite(tUs) || !Number.isFinite(value)) return null;
    if (this.#lastT !== null && tUs <= this.#lastT) return null; // non-monotonic: ignore
    const dtS = this.#lastT === null ? 0 : (tUs - this.#lastT) / 1e6;
    this.#lastT = tUs;

    if (this.#state === "suspended") return null;

    if (dtS > this.#cfg.gapS || !this.#smooth.primed) {
      this.#smooth.reset(value);
      this.#base.reset(value);
      this.#dev = 0;
        this.#state = "settling";
      this.#settleUntil = tUs + this.#cfg.settleS * 1e6;
      return null;
    }
    if (Number.isNaN(this.#settleUntil)) this.#settleUntil = tUs + this.#cfg.settleS * 1e6;

    const s = this.#smooth.update(value, dtS);
    const thr = this.#cfg.threshold;
    this.#dev = this.#cfg.polarity * (s - this.#base.value);

    // Track the baseline continuously (so resting crests and troughs average out around it),
    // except mid-gesture, when a deliberate breath must not drag it upward.
    if (this.#state !== "rising") this.#base.update(s, dtS);

    switch (this.#state) {
      case "settling":
        if (tUs >= this.#settleUntil) this.#state = "idle";
        return null;

      case "idle":
        if (this.#dev > thr) {
          this.#state = "rising";
          this.#tAbove = tUs;
          this.#peak = this.#dev;
        }
        return null;

      case "rising": {
        const heldS = (tUs - this.#tAbove) / 1e6;
        if (this.#dev > this.#peak) this.#peak = this.#dev;
        if (heldS > this.#cfg.maxGestureS) return this.#discard(tUs);
        if (heldS < this.#cfg.minAboveS) {
          // Fell back below threshold too soon: a spike, not a breath.
          if (this.#dev <= 0.8 * thr) return this.#discard(tUs);
          return null;
        }
        const pastApex = this.#dev <= this.#peak * (1 - this.#cfg.fallFraction);
        if (pastApex || heldS >= this.#cfg.maxHoldS) {
          const ev: SwitchEvent = {
            type: "select",
            tUs,
            strength: this.#peak / thr,
          };
          this.#state = "refractory";
          this.#tFire = tUs;
          return ev;
        }
        return null;
      }

      case "refractory": {
        const sinceS = (tUs - this.#tFire) / 1e6;
        if (sinceS >= this.#cfg.refractoryS && this.#dev < this.#cfg.rearmFraction * thr) {
          this.#state = "idle";
        } else if (sinceS > this.#cfg.maxGestureS + this.#cfg.refractoryS) {
          // Stuck high (baseline shifted): adopt the new level instead of locking up.
          this.#base.reset(s);
          this.#dev = 0;
          this.#state = "idle";
        }
        return null;
      }

      default:
        return null;
    }
  }

  #discard(tUs: number): null {
    this.#state = "refractory";
    this.#tFire = tUs - (this.#cfg.refractoryS - 0.3) * 1e6; // short cool-down only
    return null;
  }
}
