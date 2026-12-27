/**
 * Eye switch: a deliberate eye closure is a key press.
 *
 * A natural blink keeps the eyes shut for about 100–400 ms. A press needs the eyes to stay
 * closed for `holdMs` (0.9 s by default), so ordinary blinking selects nothing. The press fires
 * while the eyes are still closed, so the person hears the tone and knows they can open them.
 *
 * The input is the eye state measured from facial landmarks. Each sample has the camera
 * image's capture time. On a busy computer the camera signal can pause for a moment: a gap
 * up to `maxGapMs` counts as closed when the eyes are closed on both sides of it. A longer gap does not
 * cancel the closure, but its time does not count. After more than `graceMs` the eyes must be seen open
 * again. In simulated blinking, 600 ms gave no false press on a steady signal and recognized about 90% of
 * 1.5 s closures on a badly interrupted one, against 40% with 400 ms.
 */
export interface EyeSwitchOptions {
  /** How long the eyes must stay closed for a press. */
  holdMs: number;
  /** After a press (and at the start) the eyes must be open this long before the next press can begin. */
  rearmMs: number;
  /** The time of a larger gap between samples does not count as closed. */
  maxGapMs: number;
  /** An even larger gap breaks a closure. */
  graceMs: number;
}

export const EYE_HOLDS = { short: 600, standard: 900, long: 1300 } as const;
export type EyeHold = keyof typeof EYE_HOLDS;

export function parseEyeHold(value: unknown): EyeHold {
  return value === "short" || value === "long" ? value : "standard";
}

export const DEFAULT_EYE_SWITCH: EyeSwitchOptions = { holdMs: EYE_HOLDS.standard, rearmMs: 300, maxGapMs: 600, graceMs: 1000 };

export interface EyePress {
  /** When the eyes closed (the moment the person acted). */
  onsetMs: number;
  /** When the closure reached `holdMs`. */
  atMs: number;
}

export class EyeSwitch {
  #opts: EyeSwitchOptions;
  #lastMs: number | null = null;
  #closedSince: number | null = null;
  /** Time inside the current closure in which the eyes were not observed. */
  #unseenMs = 0;
  #openSince: number | null = null;
  #armed = false;
  #closed = false;

  constructor(opts: Partial<EyeSwitchOptions> = {}) {
    this.#opts = { ...DEFAULT_EYE_SWITCH, ...opts };
  }

  get opts(): Readonly<EyeSwitchOptions> {
    return this.#opts;
  }

  configure(patch: Partial<EyeSwitchOptions>): void {
    this.#opts = { ...this.#opts, ...patch };
  }

  /** Forget the current closure (e.g. the camera lost the face). The eyes must be seen open again first. */
  reset(): void {
    this.#lastMs = null;
    this.#closedSince = null;
    this.#openSince = null;
    this.#armed = false;
    this.#closed = false;
  }

  /** True when the last sample said the eyes were closed. */
  get closed(): boolean {
    return this.#closed;
  }

  /** First closed frame of a closure that can still select. */
  get pendingOnsetMs(): number | null {
    return this.#armed ? this.#closedSince : null;
  }

  /** 0 → 1 while a press-able closure is building up; 0 when the eyes are open or the switch is not armed. */
  get progress(): number {
    if (!this.#armed || this.#closedSince === null || this.#lastMs === null) return 0;
    return Math.min(1, (this.#lastMs - this.#closedSince - this.#unseenMs) / this.#opts.holdMs);
  }

  /** @returns a press when this sample completes a deliberate closure. */
  push(tMs: number, closed: boolean): EyePress | null {
    if (!Number.isFinite(tMs) || (this.#lastMs !== null && tMs <= this.#lastMs)) return null;
    const gap = this.#lastMs === null ? Infinity : tMs - this.#lastMs;
    if (gap > this.#opts.graceMs) this.reset();
    this.#lastMs = tMs;
    this.#closed = closed;
    // Samples may be sparse while nothing changes: open-since-long-enough re-arms on any next sample.
    if (!this.#armed && this.#openSince !== null && tMs - this.#openSince >= this.#opts.rearmMs) this.#armed = true;

    if (!closed) {
      this.#closedSince = null;
      if (this.#openSince === null || gap > this.#opts.maxGapMs) this.#openSince = tMs;
      if (!this.#armed && tMs - this.#openSince >= this.#opts.rearmMs) this.#armed = true;
      return null;
    }
    this.#openSince = null;
    if (this.#closedSince === null) {
      this.#closedSince = tMs;
      this.#unseenMs = 0;
    } else if (gap > this.#opts.maxGapMs) this.#unseenMs += gap;
    if (!this.#armed || tMs - this.#closedSince - this.#unseenMs < this.#opts.holdMs) return null;
    this.#armed = false;
    return { onsetMs: this.#closedSince, atMs: tMs };
  }
}
