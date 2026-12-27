import { en } from "../lang/en.ts";
import { WORD_TAIL, type LanguagePack } from "./language.ts";

export interface Suggestion {
  kind: "word" | "phrase";
  text: string;
}

/** Local frequency + recency word prediction. Nothing leaves the device. */
export class Predictor {
  readonly #base = new Map<string, number>();
  /** How each known word is written (German nouns keep their capital letter). */
  readonly #form = new Map<string, string>();
  readonly #learned = new Map<string, number>();
  readonly #phrases: readonly string[];
  readonly #locale: string;

  constructor(vocab: readonly string[] = en.vocabulary, phrases: readonly string[] = en.starterPhrases, locale = "en-US") {
    this.#locale = locale;
    vocab.forEach((w, i) => {
      const key = this.#key(w);
      if (this.#base.has(key)) return; // the first (higher ranked) spelling wins
      this.#base.set(key, vocab.length - i);
      this.#form.set(key, w);
    });
    this.#phrases = phrases;
  }

  static forLanguage(pack: LanguagePack): Predictor {
    return new Predictor(pack.vocabulary, pack.starterPhrases, pack.locale);
  }

  #key(word: string): string {
    return word.toLocaleLowerCase(this.#locale);
  }

  /** Remember that the user used this word; it ranks higher from now on. */
  learn(word: string): void {
    const w = this.#key(word).replace(/[^\p{L}']/gu, "");
    if ([...w].length < 2) return;
    this.#learned.set(w, (this.#learned.get(w) ?? 0) + 1);
  }

  /** What was learned from use (for local persistence). */
  exportLearned(): Record<string, number> {
    return Object.fromEntries(this.#learned);
  }

  importLearned(data: unknown): void {
    if (typeof data !== "object" || data === null) return;
    for (const [w, n] of Object.entries(data)) {
      if (/^[\p{L}']{2,32}$/u.test(w) && typeof n === "number" && Number.isFinite(n) && n > 0) {
        this.#learned.set(w, Math.min(500, Math.floor(n)));
      }
    }
  }

  forgetLearned(): void {
    this.#learned.clear();
  }

  #score(w: string): number {
    return (this.#base.get(w) ?? 0) + (this.#learned.get(w) ?? 0) * 40;
  }

  suggest(text: string, n = 4): Suggestion[] {
    if (text.trim() === "") return this.#phrases.slice(0, n).map((p) => ({ kind: "phrase", text: p }));
    const all = new Set<string>([...this.#base.keys(), ...this.#learned.keys()]);
    const endsWithSpace = /\s$/.test(text);
    const prefix = endsWithSpace ? "" : (this.#key(text).match(WORD_TAIL)?.[0] ?? "");
    if (!endsWithSpace && prefix === "") return [];
    const out = [...all]
      .filter((w) => w.startsWith(prefix) && w !== prefix && (prefix !== "" || [...w].length > 1))
      .sort((a, b) => this.#score(b) - this.#score(a) || a.localeCompare(b, this.#locale));
    return out.slice(0, n).map((w) => ({ kind: "word", text: this.#form.get(w) ?? w }));
  }
}
