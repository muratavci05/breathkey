import type { VoiceGender } from "../core/voice.ts";
import { MESSAGES } from "../lang/index.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";

/** The two female / male voice choices (start page and settings), kept in step. */
export class VoicePicker {
  readonly #app: AppContext;
  readonly #speak: (text: string) => unknown;
  #request = 0;

  constructor(app: AppContext, speak: (text: string) => unknown) {
    this.#app = app;
    this.#speak = speak;
  }

  async refresh(): Promise<void> {
    const request = ++this.#request;
    const lang = this.#app.lang;
    const gender = this.#app.cfg.voiceGender;
    const options = ["female", "male"] as const;
    const [female, male] = await Promise.all(options.map((option) => this.#app.bridge.voiceInfo(lang, option).catch(() => ({ name: null, exact: false }))));
    if (request !== this.#request) return;

    const voices = { female, male };
    for (const id of ["voice-gender", "voice-gender-w"]) {
      const select = $<HTMLSelectElement>(id);
      for (const option of options) {
        const item = select.options.namedItem(`${id}-${option}`);
        if (!item) continue;
        const name = voices[option]?.name;
        item.textContent = this.#app.t(`voice.${option}`) + (name ? ` · ${name}` : "");
      }
    }
    const name = voices[gender]?.name;
    const message = name ? this.#app.t("voice.using", { name }) : this.#app.t(gender === "male" ? "voice.noMale" : "voice.noFemale");
    for (const id of ["voice-note", "voice-note-w"]) if ($(id).textContent !== message) $(id).textContent = message;
    for (const id of ["voice-test", "voice-test-w"]) $<HTMLButtonElement>(id).disabled = !name;
  }

  bind(): void {
    const pick = (id: string) => {
      const sel = $<HTMLSelectElement>(id);
      sel.onchange = () => {
        this.#app.cfg.voiceGender = sel.value === "male" ? "male" : ("female" satisfies VoiceGender);
        void this.#app.persist({ voiceGender: this.#app.cfg.voiceGender });
        $<HTMLSelectElement>("voice-gender").value = this.#app.cfg.voiceGender;
        $<HTMLSelectElement>("voice-gender-w").value = this.#app.cfg.voiceGender;
        void this.refresh();
      };
    };
    pick("voice-gender");
    pick("voice-gender-w");
    for (const id of ["voice-test", "voice-test-w"]) {
      $(id).onclick = () => void this.#speak(MESSAGES[this.#app.lang]["voice.sample"]);
    }
  }

  relabel(): void {
    // voice choices are named in the current language
    for (const id of ["voice-gender", "voice-gender-w"]) {
      const g = $<HTMLSelectElement>(id);
      g.replaceChildren(
        ...(["female", "male"] as const).map((v) => {
          const o = document.createElement("option");
          o.value = v;
          o.id = `${id}-${v}`;
          o.textContent = this.#app.t(v === "female" ? "voice.female" : "voice.male");
          return o;
        }),
      );
      g.value = this.#app.cfg.voiceGender;
    }
    void this.refresh();
  }
}
