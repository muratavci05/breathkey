import type { LanguageCode } from "../core/language.ts";
import { knownTranslation } from "../core/translation.ts";
import type { AppleHelper } from "./apple-helper.ts";

interface TranslationJob {
  key: string;
  result: Promise<string | null>;
}

const WARM_UP: Record<LanguageCode, string> = { en: "Hello", de: "Hallo", tr: "Merhaba" };

/** Translates on this Mac. Only the current draft is retained; an outdated one is skipped. */
export class LocalTranslation {
  readonly #helper: Pick<AppleHelper, "translate">;
  #job: TranslationJob | null = null;
  #previous: Promise<unknown> = Promise.resolve();

  constructor(helper: Pick<AppleHelper, "translate">) {
    this.#helper = helper;
  }

  /** Load the translator before the first message needs it. */
  warm(from: LanguageCode, to: LanguageCode): void {
    if (from !== to) this.#previous = this.#previous.then(() => this.#helper.translate(WARM_UP[from], from, to));
  }

  translate(text: string, from: LanguageCode, to: LanguageCode): Promise<string | null> {
    const clean = text.trim();
    const known = knownTranslation(clean, from, to);
    if (known !== null) {
      this.clear();
      return Promise.resolve(known);
    }
    const key = JSON.stringify([from, to, clean]);
    if (this.#job?.key === key) return this.#job.result;
    const job: TranslationJob = {
      key,
      result: this.#previous.then(async () => {
        if (this.#job !== job) return null;
        const translated = await this.#helper.translate(clean, from, to);
        if (this.#job !== job) return null;
        if (translated === null) this.#job = null; // the next attempt asks again
        return translated;
      }),
    };
    this.#job = job;
    this.#previous = job.result;
    return job.result;
  }

  clear(): void {
    this.#job = null;
  }
}
