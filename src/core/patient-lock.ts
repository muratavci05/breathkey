import type { FaceBox } from "./types.ts";
import type { WriterObservation } from "./writer-match.ts";

/**
 * Tracks a face at the writer's position for the current session. A reset, a missing
 * track, or a box outside the learned position invalidates continuity. A new matching
 * box needs explicit confirmation before eye input resumes. Geometry alone cannot
 * establish who is in front of the camera.
 */
export interface PatientLockOptions {
  /** The face centre may move this many locked face widths away (head turns, leaning). */
  maxShift: number;
  /** Allowed face size, relative to the locked size (leaning closer or back). */
  minScale: number;
  maxScale: number;
  /** After a face switch, or when the patient comes back, the match must hold this long. */
  confirmMs: number;
  /** At least this many face boxes are needed to learn the lock. */
  minLearnBoxes: number;
  /** Learning only uses this many of the most recent boxes. */
  learnWindow: number;
  /** This share of the learned boxes must agree with each other, or someone else was in view. */
  minAgreement: number;
  /** Without a face box for this long the face counts as gone (raised to 3× the measured box interval). */
  minStaleMs: number;
  /** Matched frames slowly follow the patient's drift over hours (time constant, ms); 0 turns it off. */
  driftMs: number;
}

export const DEFAULT_PATIENT_LOCK: PatientLockOptions = {
  maxShift: 0.6,
  minScale: 0.75,
  maxScale: 1.33,
  confirmMs: 500,
  minLearnBoxes: 20,
  learnWindow: 150,
  minAgreement: 0.8,
  minStaleMs: 600,
  driftMs: 60_000,
};

export type PatientState =
  /** Nothing learned: the lock does not filter (strict single-person rules apply instead). */
  | "off"
  /** The followed face is the patient. */
  | "patient"
  /** The followed face matches, but only since a moment ago. */
  | "checking"
  /** A stable face is in the writer's place and confirmation is still pending. */
  | "rejoin"
  /** The SDK follows a face that is not the patient. */
  | "someone-else"
  /** No face box arrived lately. */
  | "no-face";

export type LockResult = { ok: true } | { ok: false; reason: "no-faces" | "too-few" | "inconsistent" };

interface Ref {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

export class PatientLock {
  readonly #opts: PatientLockOptions;
  #learn: FaceBox[] = [];
  #ref: Ref | null = null;
  #staleMs: number;
  #lastUs: number | null = null;
  #lastMatch = false;
  #matchSinceUs: number | null = null;
  #needsRejoin = false;

  constructor(opts: Partial<PatientLockOptions> = {}) {
    this.#opts = { ...DEFAULT_PATIENT_LOCK, ...opts };
    this.#staleMs = this.#opts.minStaleMs;
  }

  get locked(): boolean {
    return this.#ref !== null;
  }

  /** How many face boxes the learning has seen so far. */
  get learned(): number {
    return this.#learn.length;
  }

  /** Forget the patient and start learning again. */
  clear(): void {
    this.#learn = [];
    this.#ref = null;
    this.#lastUs = null;
    this.#lastMatch = false;
    this.#matchSinceUs = null;
    this.#needsRejoin = false;
  }

  /** True while the face in the patient's place must confirm before it can select again. */
  get needsRejoin(): boolean {
    return this.#needsRejoin;
  }

  requireRejoin(): void {
    if (this.locked) this.#needsRejoin = true;
  }

  /** Confirmation is valid only for a fresh, stable match. */
  confirmRejoin(nowUs: number): boolean {
    if (this.state(nowUs) !== "rejoin") return false;
    this.#needsRejoin = false;
    return true;
  }

  /** A face box seen while setting up, with only the patient in view. */
  learn(face: FaceBox): void {
    if (!PatientLock.#valid(face)) return;
    const last = this.#learn[this.#learn.length - 1];
    if (last && face.tUs <= last.tUs) return;
    // The SDK switched faces: what came before may have been someone else.
    if (face.reset) this.#learn = [];
    this.#learn.push(face);
    if (this.#learn.length > this.#opts.learnWindow) this.#learn.shift();
  }

  /** Turn what was learned into the lock. */
  lock(): LockResult {
    const boxes = this.#learn;
    if (boxes.length === 0) return { ok: false, reason: "no-faces" };
    if (boxes.length < this.#opts.minLearnBoxes) return { ok: false, reason: "too-few" };
    const ref: Ref = {
      cx: median(boxes.map((b) => b.cx)),
      cy: median(boxes.map((b) => b.cy)),
      w: median(boxes.map((b) => b.w)),
      h: median(boxes.map((b) => b.h)),
    };
    const agree = boxes.filter((b) => this.#matches(b, ref)).length / boxes.length;
    if (agree < this.#opts.minAgreement) return { ok: false, reason: "inconsistent" };
    const gaps = boxes.slice(1).map((b, i) => (b.tUs - (boxes[i] as FaceBox).tUs) / 1000);
    this.#staleMs = Math.max(this.#opts.minStaleMs, 3 * (gaps.length ? median(gaps) : 0));
    this.#ref = ref;
    this.#learn = [];
    // the patient is in view right now: no confirmation wait for the first press
    const last = boxes[boxes.length - 1] as FaceBox;
    this.#lastUs = last.tUs;
    this.#lastMatch = true;
    this.#matchSinceUs = last.tUs - this.#opts.confirmMs * 1000;
    this.#needsRejoin = false;
    return { ok: true };
  }

  /** A face box from the camera while the keyboard runs. */
  push(face: FaceBox): void {
    const ref = this.#ref;
    if (!ref || !PatientLock.#valid(face)) return;
    if (this.#lastUs !== null && face.tUs <= this.#lastUs) return;
    const gapMs = this.#lastUs === null ? Infinity : (face.tUs - this.#lastUs) / 1000;
    this.#lastUs = face.tUs;
    const match = this.#matches(face, ref);
    if (face.reset || gapMs > this.#staleMs || !match) this.requireRejoin();
    if (!match) {
      this.#lastMatch = false;
      this.#matchSinceUs = null;
      return;
    }
    if (face.reset || !this.#lastMatch || gapMs > this.#staleMs || this.#matchSinceUs === null) this.#matchSinceUs = face.tUs;
    this.#lastMatch = true;
    if (this.#opts.driftMs > 0 && !this.#needsRejoin) {
      const a = Math.min(1, gapMs / this.#opts.driftMs);
      ref.cx += a * (face.cx - ref.cx);
      ref.cy += a * (face.cy - ref.cy);
      ref.w += a * (face.w - ref.w);
      ref.h += a * (face.h - ref.h);
    }
  }

  /** @param nowUs the current time on the face boxes' clock (microseconds) */
  state(nowUs: number): PatientState {
    if (!this.#ref) return "off";
    if (this.#lastUs === null || (nowUs - this.#lastUs) / 1000 > this.#staleMs) return "no-face";
    if (!this.#lastMatch || this.#matchSinceUs === null) return "someone-else";
    if ((nowUs - this.#matchSinceUs) / 1000 < this.#opts.confirmMs) return "checking";
    return this.#needsRejoin ? "rejoin" : "patient";
  }

  #matches(b: FaceBox, ref: Ref): boolean {
    const shift = Math.hypot(b.cx - ref.cx, b.cy - ref.cy) / ref.w;
    const scale = b.w / ref.w;
    return shift <= this.#opts.maxShift && scale >= this.#opts.minScale && scale <= this.#opts.maxScale;
  }

  static #valid(b: FaceBox): boolean {
    return [b.tUs, b.cx, b.cy, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0;
  }
}

const MATCH_SETTLE_MS = 500;

/** Continuity when the camera source already matches the writer against a session reference. */
export class VerifiedWriter {
  #matchedSinceMs: number | null = null;
  #paused = false;
  #awaitingOpenEyes = false;

  update(observation: WriterObservation, nowMs: number): void {
    if (observation === "matched") {
      this.#matchedSinceMs ??= nowMs;
      return;
    }
    if (this.#matchedSinceMs !== null) this.#awaitingOpenEyes = true;
    this.#matchedSinceMs = null;
    if (observation === "ambiguous" || observation === "other") this.pause();
  }

  state(nowMs: number): PatientState {
    if (this.#matchedSinceMs === null) return "no-face";
    if (nowMs - this.#matchedSinceMs < MATCH_SETTLE_MS) return "checking";
    return this.#paused ? "rejoin" : "patient";
  }

  get needsConfirmation(): boolean {
    return this.#paused;
  }

  get awaitingOpenEyes(): boolean {
    return this.#awaitingOpenEyes;
  }

  eyesOpened(nowMs: number): void {
    if (this.state(nowMs) === "patient") this.#awaitingOpenEyes = false;
  }

  pause(): void {
    this.#paused = true;
    this.#awaitingOpenEyes = true;
  }

  confirm(): void {
    this.#paused = false;
  }
}
