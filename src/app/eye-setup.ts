import { EYE_HOLDS, EyeSwitch, parseEyeHold } from "../core/eye-switch.ts";
import type { MessageKey } from "../lang/index.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";

/** Eye check: three deliberate closures; it fails after this much usable camera time without them. */
const EYE_TARGET = 3;
const EYE_TIMEOUT_MS = 60_000;

type Step = "comfort" | "eyes" | "failed";

/** The setup before the keyboard: wait for a usable signal, then count deliberate eye closures. */
export class EyeSetup {
  readonly #app: AppContext;
  readonly #complete: (now: number) => boolean;
  readonly #closeEyes: () => void;
  step: Step = "comfort";
  #stepStart = 0;
  #failedAt: Step = "comfort";
  #failKey: MessageKey = "cal.fail.generic";
  #simulated: number[] = [];
  #closure: EyeSwitch | null = null;
  #count = 0;
  #okMs = 0;
  #lastTick = 0;

  /** @param complete opens the keyboard; false while the faces seen do not agree yet */
  constructor(app: AppContext, complete: (now: number) => boolean, closeEyes: () => void) {
    this.#app = app;
    this.#complete = complete;
    this.#closeEyes = closeEyes;
  }

  get progress(): number {
    return this.#closure?.progress ?? 0;
  }

  reset(): void {
    this.#closure = null;
    this.#count = 0;
    this.#okMs = 0;
    this.step = "comfort";
    this.#stepStart = performance.now();
  }

  /** Discard an unfinished closure; the counted ones stay. */
  interrupt(): void {
    this.#closure?.reset();
  }

  /** @returns true when this measurement completed a deliberate closure */
  push(closed: boolean, now: number, sampleMs: number): boolean {
    if (this.step !== "eyes" || !this.#closure) return false;
    if (this.#app.engine.signalReason(now) !== "ok") {
      this.#closure.reset();
      return false;
    }
    if (!this.#closure.push(sampleMs, closed)) return false;
    this.#count++;
    // the time limit is for a setup that makes no progress, not for a slow one
    this.#okMs = 0;
    console.info(`[BreathKey] setup closure ${this.#count} counted`);
    return true;
  }

  /** @returns false when the whole setup has to start again */
  retry(now: number): boolean {
    if (this.#failedAt !== "eyes") return false;
    this.#begin(now);
    $("btn-cal-retry").hidden = true;
    return true;
  }

  tick(now: number, closed: boolean | null): void {
    const reason = this.#app.engine.signalReason(now);
    const ok = reason === "ok";
    const title = $("cal-title");
    const text = $("cal-text");
    const meta = $("cal-meta");
    $("btn-cal-retry").hidden = this.step !== "failed";

    switch (this.step) {
      case "comfort": {
        title.textContent = this.#app.t("cal.comfort.title");
        text.textContent = this.#app.t(this.#app.writerState ? "writer.comfort" : "cal.comfort.text");
        meta.textContent = ok ? this.#app.t("cal.comfort.good") : this.#app.t(`gate.${reason}`);
        if (ok && closed === false) this.#begin(now);
        break;
      }
      case "eyes": {
        title.textContent = this.#app.t("cal.eyes.title");
        text.textContent = this.#app.t("cal.eyes.text");
        if (ok) this.#okMs += now - this.#lastTick;
        this.#lastTick = now;
        if (!ok) {
          const identity = this.#app.writerState;
          const hint = this.#app.t(identity === "missing" || identity === "ambiguous" || identity === "other" ? `writer.${identity}` : `gate.${reason}`);
          meta.textContent = this.#app.t("cal.eyes.paused", { n: Math.min(this.#count, EYE_TARGET), total: EYE_TARGET, hint });
          break;
        }
        const state = closed === null ? "cal.eyes.none" : closed ? "cal.eyes.closed" : "cal.eyes.open";
        meta.textContent = this.#app.t("cal.eyes.meta", { n: Math.min(this.#count, EYE_TARGET), total: EYE_TARGET, state: this.#app.t(state) });
        if (this.#app.autopilot) {
          const t = (now - this.#stepStart) / 1000;
          for (const at of [2, 5, 8]) {
            if (t >= at && !this.#simulated.includes(at)) {
              this.#simulated.push(at);
              this.#closeEyes();
            }
          }
        }
        // The closures are done, but the faces seen did not agree: someone else was in view.
        // Learning goes on with the newest face boxes until they show only the patient.
        if (this.#count >= EYE_TARGET) {
          if (!this.#complete(now)) meta.textContent = this.#app.t("cal.eyes.lock");
        } else if (this.#okMs > EYE_TIMEOUT_MS) this.#fail("cal.fail.eyes", "eyes");
        break;
      }
      case "failed":
        // keep the failure text in the current language if it was switched meanwhile
        title.textContent = this.#app.t("cal.failed.title");
        text.textContent = this.#app.t(this.#failKey);
        meta.textContent = "";
        break;
    }
    this.#paintStepper();
  }

  #begin(now: number): void {
    this.#closure = new EyeSwitch({ holdMs: EYE_HOLDS[parseEyeHold(this.#app.cfg.eyeHold)] });
    this.#count = 0;
    this.#okMs = 0;
    this.#lastTick = now;
    this.#simulated = [];
    this.step = "eyes";
    this.#stepStart = now;
    // only the patient is in view during setup: learn where their face is
    this.#app.engine.beginPatientLock();
    this.#app.sound.cue();
    console.info(`[BreathKey] eye setup started (hold ${this.#closure.opts.holdMs} ms)`);
  }

  #fail(reason: MessageKey, at: Step): void {
    this.#failedAt = at;
    this.step = "failed";
    this.#failKey = reason;
    $("cal-title").textContent = this.#app.t("cal.failed.title");
    $("cal-text").textContent = this.#app.t(reason);
    $("btn-cal-retry").hidden = false;
    this.#app.sound.warn();
  }

  #paintStepper(): void {
    const order: Step[] = ["comfort", "eyes"];
    const cur = this.step === "failed" ? this.#failedAt : this.step;
    const idx = order.indexOf(cur);
    $("stepper")
      .querySelectorAll<HTMLElement>("li")
      .forEach((li) => {
        const i = order.indexOf(li.dataset.step as Step);
        li.hidden = i < 0;
        const state = i < 0 ? "" : i < idx ? "done" : i === idx ? "active" : "";
        if (li.dataset.state !== state) li.dataset.state = state;
      });
  }
}
