export interface FaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WriterCandidate {
  rect: FaceRect;
  descriptor: Float32Array;
}

export type WriterObservation = "matched" | "missing" | "ambiguous" | "other";

const MAX_DISTANCE = 0.46;
const MIN_MARGIN = 0.08;

function distance(a: Float32Array, b: Float32Array): number {
  if (a.length !== 128 || b.length !== a.length) return Infinity;
  return Math.sqrt(a.reduce((sum, value, i) => sum + (value - b[i]!) ** 2, 0));
}

function intersects(a: FaceRect, b: FaceRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height;
}

/** A nearby person is relevant to a handoff only if they occupy the writer's place. */
function occupiesWriterPosition(face: FaceRect, position: FaceRect): boolean {
  if (face.width < position.width * 0.55 || face.height < position.height * 0.55) return false;
  const overlapWidth = Math.min(face.x + face.width, position.x + position.width) - Math.max(face.x, position.x);
  const overlapHeight = Math.min(face.y + face.height, position.y + position.height) - Math.max(face.y, position.y);
  return overlapWidth > 0 && overlapHeight > 0 &&
    overlapWidth * overlapHeight >= 0.35 * Math.min(face.width * face.height, position.width * position.height);
}

function clipToFrame(face: FaceRect, width: number, height: number): FaceRect {
  const x = Math.max(0, face.x);
  const y = Math.max(0, face.y);
  return {
    x, y,
    width: Math.min(width, face.x + face.width) - x,
    height: Math.min(height, face.y + face.height) - y,
  };
}

export function matchWriter(
  reference: Float32Array, candidates: readonly WriterCandidate[], width: number, height: number, writerPosition?: FaceRect,
): { state: "matched"; crop: FaceRect } | { state: Exclude<WriterObservation, "matched"> } {
  const scores = candidates.map((candidate) => ({ candidate, d: distance(candidate.descriptor, reference) }))
    .filter(({ d }) => Number.isFinite(d))
    .sort((a, b) => a.d - b.d);
  const best = scores[0];
  if (!best || best.d > MAX_DISTANCE) {
    const occupant = writerPosition && scores.find(({ candidate }) => occupiesWriterPosition(candidate.rect, writerPosition));
    if (!occupant) return { state: "missing" };
    // A single weak observation can be the writer under a different pose or light.
    // It stops the input, but it does not establish that someone else took their place.
    return { state: occupant.d <= MAX_DISTANCE + MIN_MARGIN ? "missing" : "other" };
  }
  const other = scores[1];
  if (other && (other.d <= MAX_DISTANCE || other.d - best.d < MIN_MARGIN)) return { state: "ambiguous" };
  // The SDK receives only the selected face, with synthetic padding added by the caller.
  const crop = clipToFrame(best.candidate.rect, width, height);
  if (!(crop.width > 0 && crop.height > 0)) return { state: "missing" };
  if (candidates.some((candidate) => candidate !== best.candidate && intersects(candidate.rect, crop))) {
    return { state: "ambiguous" };
  }
  return { state: "matched", crop };
}

/** Requires fresh, sustained evidence before an interruption becomes an operator lock. */
export class WriterConflict {
  #kind: "ambiguous" | "other" | null = null;
  #since = 0;
  #last = 0;

  isConfirmed(kind: WriterObservation, nowMs: number): boolean {
    if (kind === "matched" || kind === "missing") {
      this.#kind = null;
      return false;
    }
    if (kind !== this.#kind || nowMs - this.#last > 500) {
      this.#kind = kind;
      this.#since = nowMs;
    }
    this.#last = nowMs;
    const requiredMs = kind === "other" ? 800 : 500;
    return nowMs - this.#since >= requiredMs;
  }
}
