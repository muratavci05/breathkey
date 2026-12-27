import type { LanguageCode } from "./language.ts";
import { PACKS } from "../lang/index.ts";

/** Exact, reviewed translations of the built-in communication phrases. */
export function knownTranslation(text: string, from: LanguageCode, to: LanguageCode): string | null {
  const clean = text.trim();
  if (from === to || clean === "") return clean;
  const source = PACKS[from];
  const period = clean.endsWith(".") ? "." : "";
  const normalized = clean.slice(0, clean.length - period.length).toLocaleLowerCase(source.locale);
  const index = source.starterPhrases.findIndex((phrase) => phrase.toLocaleLowerCase(source.locale) === normalized);
  const translated = PACKS[to].starterPhrases[index];
  return translated === undefined ? null : translated + period;
}
