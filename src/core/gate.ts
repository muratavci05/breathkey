import type { GateReason } from "./types.ts";

/** SmartSpectra ValidationCode integers, mirrored here so the core stays SDK-free. */
const VALIDATION_TO_REASON: Readonly<Record<number, GateReason>> = {
  0: "ok",
  1: "no-face",
  2: "multiple-faces",
  3: "face-position",
  4: "face-position",
  5: "too-dark",
  6: "too-bright",
  7: "chest-not-visible",
  10: "camera-tuning",
  11: "frame-rate",
  12: "motion",
  13: "face-position",
  14: "face-position",
  15: "face-position",
  16: "face-position",
  17: "face-position",
};

export function reasonFromValidationCode(code: number): GateReason {
  return VALIDATION_TO_REASON[code] ?? "no-signal";
}

export interface GateOptions {
  /** The gate closes if no usable sample arrived for this long (wall clock ms). */
  staleAfterMs: number;
  /** Keep checking for fresh camera validation while the real SDK is streaming. */
  validationStaleAfterMs: number | null;
  /** The gate stays closed for this long after the first sample (wall clock ms). */
  warmupMs: number;
  /**
   * "Soft" bad states (chest or face position, camera tuning, slow frames) flicker in real use:
   * in a real recording the SDK's valid periods had a median length of 0.13 s, so a gate that closed
   * on every flicker closed 26 times in 75 s. A soft state must now last this long to close the gate.
   * "Hard" states (no face, two people, motion, too dark or too bright, unknown codes) always close it at once.
   */
  softCloseAfterMs: number;
  /** After the gate closed, the camera must report OK for this long (without interruption) before it reopens. */
  reopenAfterMs: number;
  /**
   * After a motion, lost-face or face-position disturbance the real SDK re-initialises, and its
   * measurements can stay unreliable for a while AFTER the camera already reports "OK" again. The gate
   * can therefore stay closed this long after the last such report. 0 turns it off, which is the default
   * and what eye input uses.
   */
  disturbanceHoldMs: number;
}

const DEFAULTS: GateOptions = { staleAfterMs: 1500, validationStaleAfterMs: null, warmupMs: 2000, softCloseAfterMs: 600, reopenAfterMs: 500, disturbanceHoldMs: 0 };

/** Fresh validation and the learned open-eye baseline gate eye input. Chest settling is irrelevant here. */
export const SDK_EYE_GATE: Partial<GateOptions> = { warmupMs: 0, validationStaleAfterMs: 1500 };

/** Reports that make the SDK re-initialise its trace. */
const DISTURBANCE: ReadonlySet<GateReason> = new Set<GateReason>(["motion", "no-face", "multiple-faces", "face-position"]);

const SOFT: ReadonlySet<GateReason> = new Set<GateReason>(["chest-not-visible", "face-position", "camera-tuning", "frame-rate"]);

/**
 * Safety gate. Input requires a usable camera state and flowing samples. Invalid or stale input closes the
 * gate — a closed gate can never produce a key press (fail-safe by design).
 *
 * Pass the clock (`nowMs`) to `onValidation` to get the flicker tolerance above. Without a clock the
 * gate is strict: every non-OK state closes it immediately and OK reopens it immediately.
 */
export class SafetyGate {
  readonly #opts: GateOptions;
  #validation: GateReason = "warming-up";
  #firstSampleMs: number | null = null;
  #lastSampleMs: number | null = null;
  #lastValidationMs: number | null = null;
  #hasSeenOk = false;
  #clocked = false;
  #closed = false;
  #lastBad: GateReason = "no-signal";
  #softSince: number | null = null;
  #okSince: number | null = null;
  #holdUntil = 0;

  constructor(opts: Partial<GateOptions> = {}) {
    this.#opts = { ...DEFAULTS, ...opts };
  }

  validationIsStale(nowMs: number): boolean {
    const limit = this.#opts.validationStaleAfterMs;
    return limit !== null && (this.#lastValidationMs === null || nowMs - this.#lastValidationMs > limit);
  }

  #closeExpiredSoftState(nowMs: number): void {
    if (this.#closed || this.#softSince === null || nowMs - this.#softSince < this.#opts.softCloseAfterMs) return;
    this.#closed = true;
    if (DISTURBANCE.has(this.#validation)) this.#holdUntil = nowMs + this.#opts.disturbanceHoldMs;
  }

  onValidation(code: number, nowMs?: number): void {
    const reason = reasonFromValidationCode(code);
    if (reason === "ok") this.#hasSeenOk = true;
    if (nowMs === undefined) {
      this.#clocked = false;
      this.#validation = reason;
      return;
    }
    this.#closeExpiredSoftState(nowMs);
    if (this.#lastValidationMs !== null && this.validationIsStale(nowMs)) {
      this.#closed = true;
      this.#okSince = null;
    }
    this.#lastValidationMs = nowMs;
    this.#validation = reason;
    this.#clocked = true;
    if (reason === "ok") {
      this.#softSince = null;
      this.#okSince ??= nowMs;
      if (this.#closed && nowMs - this.#okSince >= this.#opts.reopenAfterMs && nowMs >= this.#holdUntil) this.#closed = false;
      return;
    }
    this.#okSince = null;
    this.#lastBad = reason;
    if (!SOFT.has(reason)) {
      this.#closed = true;
      this.#softSince = null;
    } else {
      this.#softSince ??= nowMs;
      this.#closeExpiredSoftState(nowMs);
    }
    if (this.#closed && DISTURBANCE.has(reason)) this.#holdUntil = nowMs + this.#opts.disturbanceHoldMs;
  }

  onSample(nowMs: number): void {
    this.#firstSampleMs ??= nowMs;
    this.#lastSampleMs = nowMs;
  }

  reset(): void {
    this.#validation = "warming-up";
    this.#firstSampleMs = null;
    this.#lastSampleMs = null;
    this.#lastValidationMs = null;
    this.#hasSeenOk = false;
    this.#clocked = false;
    this.#closed = false;
    this.#softSince = null;
    this.#okSince = null;
    this.#holdUntil = 0;
  }

  reason(nowMs: number): GateReason {
    if (this.#clocked) {
      this.#closeExpiredSoftState(nowMs);
      // closed, and the camera already says OK again: the SDK is still settling after the disturbance
      if (this.#closed) return this.#validation === "ok" ? "warming-up" : this.#lastBad;
    } else if (this.#validation !== "ok" && this.#validation !== "warming-up") return this.#validation;
    if (this.#opts.validationStaleAfterMs !== null && !this.#hasSeenOk) return this.#validation;
    if (this.#lastSampleMs === null || this.#firstSampleMs === null) return "warming-up";
    if (this.validationIsStale(nowMs)) return "no-signal";
    if (nowMs - this.#lastSampleMs > this.#opts.staleAfterMs) return "no-signal";
    if (nowMs - this.#firstSampleMs < this.#opts.warmupMs) return "warming-up";
    return "ok";
  }

  isOpen(nowMs: number): boolean {
    return this.reason(nowMs) === "ok";
  }
}
