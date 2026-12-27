/**
 * Eye openness from the SDK's dense face landmarks.
 *
 * Why not the SDK's BLINKING metric: it marks the blink *event*, not the eye *state*. With the real
 * camera a deliberate 2 s eye closure was reported as only 67–171 ms of "detected", so a closure that
 * must be held for 0.9 s could never be seen. The eyelids themselves are in the landmarks the SDK
 * already delivers every frame (its graph runs MediaPipe's dense face mesh), so the closure is measured
 * there: the eye aspect ratio (EAR, Soukupová & Čech 2016) is the gap between the lids over the eye's
 * width, and it stays low for as long as the eyes stay shut.
 *
 * People differ (and the same person differs with head pose and camera angle), so there is no fixed
 * threshold: the detector learns the person's own open-eye level from the last seconds and calls the
 * eyes closed when the lid gap falls well below it.
 */

/** A landmark as the SDK delivers it. */
export interface MeshPoint {
  x?: number | null;
  y?: number | null;
}

/** Points of MediaPipe's face mesh (478 with the iris points, which come after these). */
export const MESH_POINTS = 468;

/** Per eye, in MediaPipe face-mesh order: [corner, upper lid, upper lid, corner, lower lid, lower lid]. */
const RIGHT_EYE = [33, 160, 158, 133, 153, 144] as const;
const LEFT_EYE = [362, 385, 387, 263, 373, 380] as const;
/** The outer eye corners: each eye's width must be a plausible share of their distance. */
const OUTER_CORNERS = [33, 263] as const;

function at(points: ReadonlyArray<MeshPoint>, i: number): [number, number] | null {
  const p = points[i];
  const x = p?.x;
  const y = p?.y;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}

function dist(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** EAR of one eye, or null when its points are missing or implausible. */
function eyeRatio(points: ReadonlyArray<MeshPoint>, idx: readonly number[], span: number): number | null {
  const p = idx.map((i) => at(points, i));
  if (p.some((q) => q === null)) return null;
  const [p1, p2, p3, p4, p5, p6] = p as Array<[number, number]>;
  const width = dist(p1!, p4!);
  // An eye is roughly a quarter to a half of the distance between the outer eye corners.
  if (!(width > 0) || width < span * 0.15 || width > span * 0.6) return null;
  const ear = (dist(p2!, p6!) + dist(p3!, p5!)) / (2 * width);
  return ear <= 1 ? ear : null;
}

/**
 * Both eyes' mean eye aspect ratio (about 0.25–0.35 open, below about 0.1 shut), the one usable eye's
 * ratio, or null when the points are not a face mesh (too few points or an implausible eye shape).
 */
export function eyeAspectRatio(points: ReadonlyArray<MeshPoint> | null | undefined): number | null {
  if (!points || points.length < MESH_POINTS) return null;
  const a = at(points, OUTER_CORNERS[0]);
  const b = at(points, OUTER_CORNERS[1]);
  if (!a || !b) return null;
  const span = dist(a, b);
  if (!(span > 0)) return null;
  const eyes = [eyeRatio(points, RIGHT_EYE, span), eyeRatio(points, LEFT_EYE, span)].filter((e): e is number => e !== null);
  if (eyes.length === 0) return null;
  return eyes.reduce((s, e) => s + e, 0) / eyes.length;
}

export interface EyeClosureOptions {
  /** The open-eye level is learned from this much recent history. */
  windowMs: number;
  /** The open-eye level is this percentile of the recent ratios (blinks and closures pull it down only a little). */
  openPercentile: number;
  /** Closed once the ratio falls below this share of the open-eye level… */
  closeShare: number;
  /** …and open again only above this share, so a closure does not flicker at the edge. */
  reopenShare: number;
  /** No verdict until this much history exists. */
  minHistoryMs: number;
  /** A learned open level below this is not believable (e.g. the eyes stayed shut the whole window). */
  minOpenLevel: number;
}

export const DEFAULT_EYE_CLOSURE: EyeClosureOptions = {
  windowMs: 15_000,
  openPercentile: 0.8,
  closeShare: 0.6,
  reopenShare: 0.75,
  minHistoryMs: 1000,
  minOpenLevel: 0.12,
};

/** Turns per-frame eye aspect ratios into "closed" / "open" for the person in front of the camera. */
export class EyeClosureDetector {
  readonly #opts: EyeClosureOptions;
  #hist: Array<{ t: number; ear: number }> = [];
  #closed = false;
  #openLevel: number | null = null;
  #ratio: number | null = null;
  #lastT: number | null = null;

  constructor(opts: Partial<EyeClosureOptions> = {}) {
    this.#opts = { ...DEFAULT_EYE_CLOSURE, ...opts };
  }

  /** Forget everything (another face, or the camera restarted). */
  reset(): void {
    this.#hist = [];
    this.#openLevel = null;
    this.#lastT = null;
    this.interrupt();
  }

  /** Discard a partial closure while keeping the open-eye baseline of the verified writer. */
  interrupt(): void {
    this.#closed = false;
    this.#ratio = null;
  }

  /** The learned open-eye ratio, or null while it is not known. */
  get openLevel(): number | null {
    return this.#openLevel;
  }

  /** The last frame's ratio as a share of the open-eye level (1 = fully open as usual), or null. */
  get share(): number | null {
    return this.#ratio;
  }

  /**
   * @param tMs frame time (ms, increasing)
   * @param ear the frame's eye aspect ratio, or null when no usable eyes were seen
   * @returns true closed, false open, null when it cannot be told (not enough history, no usable eyes)
   */
  push(tMs: number, ear: number | null): boolean | null {
    if (!Number.isFinite(tMs) || (this.#lastT !== null && tMs <= this.#lastT)) return null;
    this.#lastT = tMs;
    if (ear === null || !Number.isFinite(ear)) {
      // An unusable frame says nothing about the eyes: the caller sees a gap.
      this.#ratio = null;
      return null;
    }
    const o = this.#opts;
    this.#hist.push({ t: tMs, ear });
    while (this.#hist.length > 0 && (this.#hist[0] as { t: number }).t < tMs - o.windowMs) this.#hist.shift();
    const first = this.#hist[0] as { t: number };
    if (tMs - first.t < o.minHistoryMs) {
      this.#ratio = null;
      return null;
    }
    const sorted = this.#hist.map((h) => h.ear).sort((a, b) => a - b);
    const level = sorted[Math.min(sorted.length - 1, Math.floor(o.openPercentile * sorted.length))] as number;
    if (level < o.minOpenLevel) {
      this.#openLevel = null;
      this.#ratio = null;
      this.#closed = false;
      return null;
    }
    this.#openLevel = level;
    const share = ear / level;
    this.#ratio = share;
    this.#closed = this.#closed ? share < o.reopenShare : share < o.closeShare;
    return this.#closed;
  }
}
