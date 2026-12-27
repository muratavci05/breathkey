import type { EyeFrameTime } from "./types.ts";

interface SentFrame {
  at: number;
  captured: number | null;
}

const SDK_TIMESTAMP_MARGIN_MS = 60;
const CAMERA_FRAME_MARGIN_MS = 40;
/** The SDK stamps some results slightly ahead of the clock: they belong to the newest picture. */
const MAX_AHEAD_MS = 150;

/** Maps a generated SDK frame back to the original camera image that supplied its pixels. */
export class EyeFrameClock {
  readonly #frames: SentFrame[] = [];

  sent(epochMs: number, captureMs: number | null): void {
    this.#frames.push({ at: epochMs, captured: captureMs });
    while (this.#frames.length > 1 && this.#frames[1]!.at < epochMs - 3000) this.#frames.shift();
  }

  forMetric(timestampUs: number): EyeFrameTime | null {
    if (!Number.isFinite(timestampUs)) return null;
    const stamped = timestampUs / 1000;
    const newest = this.#frames.at(-1)?.at ?? -Infinity;
    if (stamped - newest > MAX_AHEAD_MS) return null;
    const time = Math.min(stamped, newest);
    const nominal = this.#at(time);
    const before = this.#at(time - SDK_TIMESTAMP_MARGIN_MS);
    const after = this.#at(time + SDK_TIMESTAMP_MARGIN_MS);
    if (!nominal || !before || !after || nominal.captured === null || before.captured === null ||
        after.captured === null || time - nominal.at > SDK_TIMESTAMP_MARGIN_MS) return null;
    if (this.#frames.some((frame) => frame.at > before.at && frame.at < after.at && frame.captured === null)) return null;
    // The video element supplies the most recent decoded image, at most about one frame before sampling.
    return { sampleMs: nominal.captured, earliestMs: before.captured - CAMERA_FRAME_MARGIN_MS, latestMs: after.captured };
  }

  #at(epochMs: number): SentFrame | undefined {
    return this.#frames.findLast((frame) => frame.at <= epochMs);
  }
}
