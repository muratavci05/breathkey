import { DEFAULT_EYE_CLOSURE } from "../core/eye-openness.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";
import { drawEyeProgress, drawSignal, type LidPoint } from "./eye-visual.ts";

/** A lid measurement older than this is no longer shown as live. */
const LID_FRESH_MS = 400;

interface EyeReading {
  /** How far the current closure is on its way to a press, 0 to 1. */
  progress: number;
  /** Input is accepted right now. */
  open: boolean;
  /** Lid gap as a share of the usual one. */
  share: number | null;
  closed: boolean | null;
}

/** The live eyelid signal: the trace, the hold bar and the figures beside them. */
export class SignalPanel {
  readonly #app: AppContext;
  #points: LidPoint[] = [];
  /** Page time of the last frame whose eyelids could be measured. */
  #measuredAt = -Infinity;
  #presses: number[] = [];
  #flashAt = -1e9;
  #textAt = -Infinity;
  #drawnAt = -Infinity;

  constructor(app: AppContext) {
    this.#app = app;
  }

  reset(): void {
    this.#points = [];
    this.#presses = [];
    this.#flashAt = -1e9;
  }

  measured(now: number): void {
    this.#measuredAt = now;
  }

  press(now: number): void {
    this.#flashAt = now;
    this.#presses = [...this.#presses.slice(-9), now];
  }

  draw(now: number, eyes: EyeReading): void {
    // The signal plot is independent of the keyboard clock.
    if (now - this.#drawnAt < 1000 / 30) return;
    this.#drawnAt = now;
    // Without a fresh measurement the trace shows a gap instead of repeating the last value.
    const share = now - this.#measuredAt < LID_FRESH_MS ? eyes.share : null;
    this.#points.push({ t: now, share });
    while (this.#points.length > 2 && (this.#points[0] as LidPoint).t < now - 13_000) this.#points.shift();
    const trace = { points: this.#points, closeShare: DEFAULT_EYE_CLOSURE.closeShare, presses: this.#presses };
    const { progress, open } = eyes;
    if (this.#app.phase === "run") {
      drawSignal($<HTMLCanvasElement>("ring-run"), now, trace, open);
      $("signal-hold").style.transform = `scaleX(${progress})`;
      this.#showText(now, share, eyes.closed);
      return;
    }
    const flash = Math.max(0, 1 - (now - this.#flashAt) / 800);
    drawEyeProgress($<HTMLCanvasElement>("ring-cal"), now, { level: progress, flash, open }, trace);
  }

  /** What the camera measures right now, in words. The figure is refreshed slowly enough to be read. */
  #showText(now: number, share: number | null, closed: boolean | null): void {
    const state = share === null || closed === null ? "none" : closed ? "closed" : "open";
    const eyes = $("signal-eyes");
    if (eyes.dataset.state === state && now - this.#textAt < 250) return;
    this.#textAt = now;
    eyes.dataset.state = state;
    eyes.textContent = this.#app.t("signal.eyes", { state: this.#app.t(`cal.eyes.${state}`) });
    // Simulated input is never labelled as camera data.
    $("signal-title").textContent = this.#app.t(this.#app.source?.kind === "sdk" ? "signal.title" : "signal.titleSim");
    $("signal-lids").textContent = share === null ? "" : this.#app.t("signal.lids", { value: Math.round(share * 100) });
  }
}
