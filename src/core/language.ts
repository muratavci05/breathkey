export type LanguageCode = "en" | "de" | "tr";

/** Labels of the keyboard's fixed keys and rows (they are part of the scanning layout). */
export interface KeyLabels {
  suggestions: string;
  controls: string;
  space: string;
  delete: string;
  speak: string;
  clear: string;
  rest: string;
  questionDismiss: string;
}

/**
 * Everything the core needs to know about one writing language. Pure data, no I/O.
 *
 * Letters are ordered by how often they occur in the language, so the most common letters
 * are reached with the fewest scanning steps. Punctuation sits with the rarest letters.
 */
export interface LanguagePack {
  readonly code: LanguageCode;
  /** BCP-47 locale: used for case mapping, sorting and speech. */
  readonly locale: string;
  /** Scanning rows of letters (lower case), most frequent first. */
  readonly letterRows: readonly string[];
  readonly keys: KeyLabels;
  /**
   * Words, most frequent / most useful first. Keep the language's own capitalisation
   * (German nouns start with a capital letter) so a suggestion can be inserted as it is.
   */
  readonly vocabulary: readonly string[];
  /** Offered while the text is empty: the highest-value messages cost one selection each. */
  readonly starterPhrases: readonly string[];
  /** Words that are always written in one form, keyed by their lower-case spelling ("i" -> "I"). */
  readonly fixedCase: Readonly<Record<string, string>>;
}

/** Upper-case one character for the language. Returns it unchanged if the result is not one character ("ß" -> "SS"). */
export function upperChar(ch: string, locale: string): string {
  const up = ch.toLocaleUpperCase(locale);
  return [...up].length === 1 ? up : ch;
}

/** Split a space separated word list, keeping the first spelling of each word (compared case-insensitively). */
export function wordList(text: string, locale: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of text.split(/\s+/)) {
    if (w === "") continue;
    const key = w.toLocaleLowerCase(locale);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out;
}

/** Characters that can be part of a word in any supported language. */
export const WORD_CHAR = /[\p{L}']/u;
export const WORD_TAIL = /[\p{L}']+$/u;
