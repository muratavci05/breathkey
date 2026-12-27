import { EYE_HOLDS, parseEyeHold } from "../core/eye-switch.ts";
import type { ScannerOptions } from "../core/scanner.ts";
import { parseLightMode, type ScreenLight } from "../core/screen-light.ts";
import type { AppContext } from "./app-context.ts";
import type { BreathKeyConfig } from "./bridge.ts";
import { $ } from "./dom.ts";

export const SPEEDS: Record<BreathKeyConfig["speed"], Partial<ScannerOptions>> = {
  relaxed: { dwellMs: 2600, firstItemExtraMs: 900 },
  standard: { dwellMs: 1800, firstItemExtraMs: 700 },
  quick: { dwellMs: 1300, firstItemExtraMs: 500 },
};

/** Keyboard speed, closure time, light, sound and preview. Changes apply at once and are saved. */
export class SettingsPanel {
  readonly #app: AppContext;
  readonly #light: ScreenLight;

  constructor(app: AppContext, light: ScreenLight) {
    this.#app = app;
    this.#light = light;
  }

  sync(): void {
    $<HTMLSelectElement>("speed").value = this.#app.cfg.speed;
    $<HTMLSelectElement>("eye-hold").value = parseEyeHold(this.#app.cfg.eyeHold);
    this.#light.setMode(parseLightMode(this.#app.cfg.screenLight));
    for (const id of ["screen-light", "lab-screen-light"]) $<HTMLSelectElement>(id).value = this.#light.mode;
    $<HTMLInputElement>("sound").checked = this.#app.cfg.soundFeedback;
    $<HTMLInputElement>("show-preview").checked = this.#app.cfg.showPreview;
  }

  bind(): void {
    this.sync();
    const speed = $<HTMLSelectElement>("speed");
    speed.onchange = () => {
      this.#app.cfg.speed = speed.value as BreathKeyConfig["speed"];
      this.#app.engine.setScanner(SPEEDS[this.#app.cfg.speed]);
      void this.#app.persist({ speed: this.#app.cfg.speed });
    };
    const hold = $<HTMLSelectElement>("eye-hold");
    hold.onchange = () => {
      this.#app.cfg.eyeHold = parseEyeHold(hold.value);
      this.#app.engine.setEyeHold(EYE_HOLDS[this.#app.cfg.eyeHold]);
      void this.#app.persist({ eyeHold: this.#app.cfg.eyeHold });
    };
    for (const id of ["screen-light", "lab-screen-light"]) {
      const select = $<HTMLSelectElement>(id);
      select.onchange = () => {
        const mode = parseLightMode(select.value);
        this.#light.setMode(mode);
        this.#app.cfg.screenLight = mode;
        $<HTMLSelectElement>("screen-light").value = mode;
        $<HTMLSelectElement>("lab-screen-light").value = mode;
        void this.#app.persist({ screenLight: mode });
      };
    }
    const sound = $<HTMLInputElement>("sound");
    sound.onchange = () => {
      this.#app.cfg.soundFeedback = sound.checked;
      this.#app.sound.enabled = sound.checked;
      void this.#app.persist({ soundFeedback: sound.checked });
    };
    const prev = $<HTMLInputElement>("show-preview");
    prev.onchange = () => {
      this.#app.cfg.showPreview = prev.checked;
      void this.#app.persist({ showPreview: prev.checked });
    };
  }
}
