import { en } from "../lang/en.ts";
import { upperChar, WORD_TAIL, type LanguageCode, type LanguagePack } from "./language.ts";
import type { AnswerIndex } from "../lang/questions.ts";
import type { Predictor } from "./predictor.ts";

export type ItemAction =
  | { kind: "char"; ch: string }
  | { kind: "word"; word: string }
  | { kind: "phrase"; text: string }
  | { kind: "space" }
  | { kind: "backspace" }
  | { kind: "speak" }
  | { kind: "reply"; index: AnswerIndex }
  | { kind: "dismiss-question" }
  | { kind: "clear" }
  | { kind: "rest" }
  | { kind: "back" }
  | { kind: "enter" }
  | { kind: "wake" };

export type Effect = { type: "speak"; text: string; lang?: LanguageCode } | { type: "changed" };

/** Holds the message being written and applies keyboard actions to it. */
export class Composer {
  #text: string;
  #spoken = false;
  readonly #predictor: Predictor;
  readonly #locale: string;
  readonly #fixedCase: Readonly<Record<string, string>>;

  constructor(predictor: Predictor, pack: Pick<LanguagePack, "locale" | "fixedCase"> = en, initialText = "") {
    this.#predictor = predictor;
    this.#locale = pack.locale;
    this.#fixedCase = pack.fixedCase;
    this.#text = initialText;
  }

  get text(): string {
    return this.#text;
  }

  /** True once this message was read aloud. It stays readable until the next one begins. */
  get spoken(): boolean {
    return this.#spoken;
  }

  /** Only the message that was really read aloud is finished; a changed draft is not. */
  markSpoken(text: string): void {
    if (this.#text.trim() !== "" && this.#text.trim() === text.trim()) this.#spoken = true;
  }

  apply(action: ItemAction): Effect[] {
    // Writing after a finished message starts a new one. Deleting or punctuating still edits the old one.
    const writes = action.kind === "word" || action.kind === "space" || (action.kind === "char" && !/[.,?!]/.test(action.ch));
    if (this.#spoken && writes) this.#text = "";
    if (writes || action.kind === "char" || action.kind === "backspace" || action.kind === "phrase" || action.kind === "clear") this.#spoken = false;
    switch (action.kind) {
      case "char": {
        let ch = action.ch.toLocaleLowerCase(this.#locale);
        if (/[.,?!]/.test(ch)) this.#text = this.#text.replace(/\s+$/, "");
        if (/\p{L}/u.test(ch) && (this.#text === "" || /[.?!]\s$/.test(this.#text))) ch = upperChar(ch, this.#locale);
        this.#text += ch;
        if (/[.?!]/.test(ch)) this.#text += " ";
        return [{ type: "changed" }];
      }
      case "space":
        if (this.#text !== "" && !/\s$/.test(this.#text)) this.#text += " ";
        return [{ type: "changed" }];
      case "backspace":
        this.#text = [...this.#text].slice(0, -1).join("");
        return [{ type: "changed" }];
      case "word": {
        const head = this.#text.replace(WORD_TAIL, "");
        const w = this.#applyCase(head, action.word);
        this.#predictor.learn(action.word);
        this.#text = `${head}${w} `;
        return [{ type: "changed" }];
      }
      case "phrase":
        this.#text = action.text;
        return [{ type: "changed" }, { type: "speak", text: action.text }];
      case "speak": {
        const t = this.#text.trim();
        if (t === "") return [];
        for (const w of t.split(/\s+/)) this.#predictor.learn(w);
        return [{ type: "speak", text: t }];
      }
      case "clear":
        this.#text = "";
        return [{ type: "changed" }];
      default:
        return [];
    }
  }

  #applyCase(head: string, word: string): string {
    const atStart = head.trim() === "" || /[.?!]\s*$/.test(head);
    const w = this.#fixedCase[word.toLocaleLowerCase(this.#locale)] ?? word;
    if (!atStart) return w;
    const [first = "", ...rest] = [...w];
    return upperChar(first, this.#locale) + rest.join("");
  }
}
