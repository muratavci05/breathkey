import type { GateReason } from "./types.ts";

export type LightMode = "off" | "auto" | "soft" | "bright";
export type LightLevel = "off" | "soft" | "bright";

export const LIGHT_MODES: readonly LightMode[] = ["off", "auto", "soft", "bright"];

export function parseLightMode(value: unknown): LightMode {
  return LIGHT_MODES.includes(value as LightMode) ? (value as LightMode) : "auto";
}

/**
 * Decides how much light the screen should add in front of the user's face.
 *
 * The SmartSpectra camera needs an even light on the face. In a dim room (a bedroom at night)
 * the screen itself is the only light source available, so BreathKey can surround its dark
 * interface with a warm, bright frame (a ring light) that lights the face.
 *
 * In "auto" the light switches on once the camera has reported "too dark" for a moment and
 * steps up to "bright" if the room is still too dark after the soft light has had time to act.
 * It never switches itself off again: turning the light off would make the camera report
 * "too dark" again and the screen would flicker. The user (or ending the session) turns it off.
 */
export class ScreenLight {
  static readonly DARK_AFTER_MS = 1500;
  static readonly STEP_UP_AFTER_MS = 6000;

  #mode: LightMode;
  #auto: LightLevel = "off";
  #darkSince: number | null = null;

  constructor(mode: LightMode = "auto") {
    this.#mode = mode;
  }

  get mode(): LightMode {
    return this.#mode;
  }

  setMode(mode: LightMode): void {
    this.#mode = mode;
    this.reset();
  }

  /** Forget what auto mode learned, e.g. when a new session starts. */
  reset(): void {
    this.#auto = "off";
    this.#darkSince = null;
  }

  update(reason: GateReason, nowMs: number): LightLevel {
    if (this.#mode === "off") return "off";
    if (this.#mode !== "auto") return this.#mode;

    if (reason !== "too-dark") {
      this.#darkSince = null;
      return this.#auto;
    }
    this.#darkSince ??= nowMs;
    const dark = nowMs - this.#darkSince;
    if (this.#auto === "off" && dark >= ScreenLight.DARK_AFTER_MS) {
      this.#auto = "soft";
      this.#darkSince = nowMs; // measure how dark it still is *with* the light on
    } else if (this.#auto === "soft" && dark >= ScreenLight.STEP_UP_AFTER_MS) {
      this.#auto = "bright";
    }
    return this.#auto;
  }
}
