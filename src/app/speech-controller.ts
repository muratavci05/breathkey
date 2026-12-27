import type { LanguageCode } from "../core/language.ts";
import { LANGUAGE_NAMES } from "../lang/index.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";

type SpeechState = "pending" | "done" | "failed" | "translationFailed" | null;

/** Translates and reads the writer's text, and prepares the likely next message ahead of time. */
export class SpeechController {
  readonly #app: AppContext;
  #request = 0;
  #state: SpeechState = null;
  #draftKey = "";
  #preparedKey: string | null = null;
  #translation: { key: string; text: string; lang: LanguageCode } | null = null;
  #draftTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(app: AppContext) {
    this.#app = app;
  }

  get speaking(): boolean {
    return this.#state === "pending";
  }

  /** The session ended: nothing prepared or requested before may still act. */
  cancel(): void {
    this.#request++;
    clearTimeout(this.#draftTimer);
    this.#draftKey = "";
    this.#preparedKey = null;
    this.#translation = null;
  }

  /** Write the status again after a language change. */
  relabel(): void {
    this.setState(this.#state);
  }

  #key(text: string, from: LanguageCode, to: LanguageCode): string {
    return JSON.stringify([from, to, this.#app.cfg.voiceGender, text.trim()]);
  }

  #translate(text: string, from: LanguageCode, to: LanguageCode): Promise<string | null> {
    return from === to
      ? Promise.resolve(text)
      : this.#app.bridge.translate(text, from, to).catch(() => null);
  }

  /**
   * Translate and synthesize ahead of time, but only when the text is likely to be read next: after a
   * complete word, or while the control keys are being scanned. Doing it after every letter competes
   * with the camera signal for the same processors.
   */
  prepareDraft(text: string, soon: boolean): void {
    if (this.#state === "pending") return;
    const from = this.#app.lang;
    const to = this.#app.partnerLanguage;
    const gender = this.#app.cfg.voiceGender;
    const draft = text.trim();
    const key = this.#key(draft, from, to);
    if (key === this.#draftKey) return;
    if (draft !== "" && !soon && !/[\s.,?!]$/.test(text)) {
      clearTimeout(this.#draftTimer);
      this.#draftKey = "";
      this.#preparedKey = null;
      this.#app.source?.setSpeechPreparing?.(false);
      return;
    }
    this.#draftKey = key;
    this.#preparedKey = null;
    if (this.#translation?.key !== key) this.#translation = null;
    clearTimeout(this.#draftTimer);
    const source = this.#app.source;
    this.#draftTimer = setTimeout(() => {
      source?.setSpeechPreparing?.(Boolean(draft) && (to === "tr" || to === "de"));
      void (async () => {
        try {
          const translated = await this.#translate(draft, from, to);
          if (this.#app.source !== source || this.#draftKey !== key) return;
          if (translated && from !== to) this.#translation = { key, text: translated, lang: to };
          const prepared = translated !== null && await this.#app.bridge.prepareSpeech(translated, to, gender);
          if (this.#app.source === source && this.#draftKey === key) this.#preparedKey = prepared ? key : null;
        } catch {
          // Confirming the text retries a failed preparation.
        } finally {
          if (this.#app.source === source && this.#draftKey === key) source?.setSpeechPreparing?.(false);
        }
      })();
    }, draft ? 240 : 0);
  }

  showTranslation(): void {
    const translated = this.#translation;
    const node = $("message-translation");
    const current = translated?.key === this.#draftKey ? translated : null;
    node.hidden = current === null;
    if (!current) return;
    const label = $("message-translation-lang");
    const text = $("message-translation-text");
    if (label.textContent !== LANGUAGE_NAMES[current.lang]) label.textContent = LANGUAGE_NAMES[current.lang];
    text.lang = current.lang;
    if (text.textContent !== current.text) text.textContent = current.text;
  }

  setState(state: SpeechState): void {
    this.#state = state;
    const node = $("run-speech-status");
    node.hidden = state === null;
    node.dataset.state = state ?? "";
    node.textContent = state ? this.#app.t(`speech.${state}`) : "";
  }

  async speak(text: string, lang = this.#app.lang, showStatus = false, from = lang): Promise<boolean> {
    const request = ++this.#request;
    const engine = this.#app.engine;
    const pause = this.#app.phase === "run";
    const source = this.#app.source;
    const gender = this.#app.cfg.voiceGender;
    const key = this.#key(text, from, lang);
    if (pause) {
      clearTimeout(this.#draftTimer);
      engine.setSpeaking(true, performance.now());
      const needsSynthesis = (from !== lang || lang === "tr" || lang === "de") && this.#preparedKey !== key;
      if (this.#preparedKey !== key) this.#preparedKey = null;
      source?.setSpeechActive?.(needsSynthesis);
    }
    this.setState(showStatus || pause ? "pending" : null);
    if (showStatus) console.info(`[BreathKey] speech requested: ${from} → ${lang}`);
    const translated = await this.#translate(text, from, lang);
    if (request !== this.#request) return false;
    if (translated && from !== lang && pause && showStatus && engine.view(performance.now()).text.trim() === text.trim()) {
      this.#draftKey = key;
      this.#translation = { key, text: translated, lang };
    }
    const result = translated !== null && await this.#app.bridge.speak(translated, lang, gender).catch(() => false);
    if (request !== this.#request) return false;
    if (pause && this.#app.engine === engine && this.#app.source === source) {
      source?.setSpeechActive?.(false);
      engine.setSpeaking(false, performance.now());
      if (this.#preparedKey === null) this.#draftKey = "";
    }
    if (showStatus || pause) {
      this.setState(translated === null ? "translationFailed" : result ? "done" : "failed");
      console.info(`[BreathKey] speech ${result ? "completed" : "failed"}: ${lang}`);
    } else if (!result) this.#app.showNotice("notice.speech");
    if (result && this.#app.notice === "notice.speech") this.#app.showNotice(null);
    return result;
  }
}
