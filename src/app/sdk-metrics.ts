import { eyeAspectRatio } from "../core/eye-openness.ts";
import type { EyeFrameTime, FaceBox } from "../core/types.ts";
import type { SourceHandlers } from "./source.ts";
import type { decodeMetrics } from "./sdk-runtime.ts";

interface VerifiedFrames {
  accepts(timestampUs: number): boolean;
  eyeFrameTime(timestampUs: number): EyeFrameTime | null;
}

/** protobuf timestamps can be plain numbers or Long objects. */
function toNumber(t: unknown): number {
  if (typeof t === "number") return t;
  if (t && typeof (t as { toNumber?: () => number }).toNumber === "function") return (t as { toNumber: () => number }).toNumber();
  return Number(t);
}

/** The box around a face's landmark points, or null when there are too few usable points. */
function faceBox(points: ReadonlyArray<{ x?: number | null; y?: number | null }> | null | undefined, tUs: number, reset: boolean): FaceBox | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let n = 0;
  for (const p of points ?? []) {
    const x = p.x;
    const y = p.y;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    n++;
  }
  if (n < 3 || maxX <= minX || maxY <= minY) return null;
  return { tUs, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY, reset };
}

/** Orders and deduplicates SDK history for one camera session. */
export class SdkMetrics {
  readonly #useBlink: boolean;
  #lastBlinkUs = 0;
  #lastFaceUs = 0;
  #meshReported = false;
  #unplaced = 0;

  constructor(useBlink: boolean) {
    this.#useBlink = useBlink;
  }

  feed(m: ReturnType<typeof decodeMetrics>, h: SourceHandlers, writer: VerifiedFrames | null): void {
    // A reset means the SDK can no longer link this track to the previous face.
    // Of the landmarks only the box around them (for the patient lock) and the eye openness (the eye
    // switch) are kept; the raw landmark points are discarded.
    let trackReset = false;
    const faces = (m.face?.landmarks ?? [])
      .map((face) => ({ face, tUs: toNumber(face.timestamp) }))
      .filter((x) => Number.isFinite(x.tUs) && x.tUs > this.#lastFaceUs && (!writer || writer.accepts(x.tUs)))
      .sort((a, b) => a.tUs - b.tUs);
    for (const { face, tUs } of faces) {
      if (tUs <= this.#lastFaceUs) continue;
      const reset = this.#lastFaceUs > 0 && face.reset === true;
      trackReset ||= reset;
      this.#lastFaceUs = tUs;
      const box = faceBox(face.value, tUs, reset);
      if (box) h.face?.(box);
      const ear = eyeAspectRatio(face.value);
      if (!this.#meshReported) {
        this.#meshReported = true;
        console.info(`[BreathKey] face landmarks: ${face.value?.length ?? 0} points, eye ratio ${ear === null ? "not measurable" : ear.toFixed(3)}`);
      }
      const frameTime = writer?.eyeFrameTime(tUs);
      if (!writer || frameTime) h.eyeOpenness?.(tUs, ear, frameTime ?? undefined);
      this.#unplaced = writer && !frameTime ? this.#unplaced + 1 : 0;
      if (this.#unplaced === 60) console.warn(`[BreathKey] eye measurements do not match any camera picture (stamp ${Math.round(tUs / 1000 - Date.now())} ms from now).`);
    }
    if (trackReset) h.subjectInterrupted?.();
    if (this.#useBlink && h.blink) {
      const blinks = (m.face?.blinking ?? [])
        .map((b) => ({ tUs: toNumber(b.timestamp), detected: b.detected === true }))
        .filter((b) => Number.isFinite(b.tUs) && b.tUs > this.#lastBlinkUs)
        .sort((a, b) => a.tUs - b.tUs);
      for (const b of blinks) {
        if (b.tUs <= this.#lastBlinkUs) continue;
        this.#lastBlinkUs = b.tUs;
        h.blink(b.tUs, b.detected);
      }
    }
  }
}
