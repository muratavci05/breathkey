import type { LanguageCode, LanguagePack } from "../core/language.ts";
import { de } from "./de.ts";
import { en } from "./en.ts";
import { messagesDe } from "./messages.de.ts";
import { messagesEn, type MessageKey, type Messages } from "./messages.en.ts";
import { messagesTr } from "./messages.tr.ts";
import { tr } from "./tr.ts";

export type { MessageKey, Messages };

export const LANGUAGE_CODES: readonly LanguageCode[] = ["en", "de", "tr"];

/** Each language is named in its own language, so a person can always find theirs. */
export const LANGUAGE_NAMES: Readonly<Record<LanguageCode, string>> = { en: "English", de: "Deutsch", tr: "Türkçe" };

export const PACKS: Readonly<Record<LanguageCode, LanguagePack>> = { en, de, tr };
export const MESSAGES: Readonly<Record<LanguageCode, Messages>> = { en: messagesEn, de: messagesDe, tr: messagesTr };

export function isLanguageCode(v: unknown): v is LanguageCode {
  return typeof v === "string" && (LANGUAGE_CODES as readonly string[]).includes(v);
}

/** "auto" means: follow the computer's language until the person chooses one. */
export type LanguageSetting = LanguageCode | "auto";

export function parseLanguageSetting(v: unknown): LanguageSetting {
  return isLanguageCode(v) ? v : "auto";
}

/** Pick the first supported language from a preference list such as `navigator.languages`; English if none. */
export function detectLanguage(preferred: readonly string[]): LanguageCode {
  for (const tag of preferred) {
    const primary = tag.toLowerCase().split(/[-_]/)[0];
    if (isLanguageCode(primary)) return primary;
  }
  return "en";
}

export function resolveLanguage(setting: LanguageSetting, preferred: readonly string[]): LanguageCode {
  return setting === "auto" ? detectLanguage(preferred) : setting;
}

/** Replace `{name}` placeholders. A placeholder without a value is left visible, never silently dropped. */
export function format(template: string, params?: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (params && name in params ? String(params[name]) : whole));
}

export function translate(lang: LanguageCode, key: MessageKey, params?: Readonly<Record<string, string | number>>): string {
  return format(MESSAGES[lang][key], params);
}
