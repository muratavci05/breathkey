import type { LanguageCode } from "./language.ts";

export type VoiceGender = "female" | "male";

export interface InstalledVoice {
  /** Exactly as the system lists it; this is what is passed to `say -v`. */
  name: string;
  /** BCP-47 style, e.g. "de-DE". */
  locale: string;
}

/**
 * Well-known system voices by gender, best first. macOS does not say which gender a voice has,
 * so the pairing is a table. Novelty voices (Bells, Zarvox, ...) are deliberately not listed,
 * so they can never be chosen to read someone's words aloud.
 */
const PREFERRED: Record<LanguageCode, Record<VoiceGender, readonly string[]>> = {
  en: {
    female: ["Samantha", "Ava", "Allison", "Susan", "Karen", "Moira", "Tessa", "Fiona", "Victoria", "Kathy"],
    male: ["Daniel", "Alex", "Tom", "Aaron", "Evan", "Oliver", "Fred", "Ralph", "Eddy", "Reed", "Rocko", "Grandpa"],
  },
  de: {
    female: ["Anna", "Petra", "Helena", "Sandy", "Shelley", "Flo", "Grandma"],
    male: ["Markus", "Yannick", "Viktor", "Eddy", "Reed", "Rocko", "Grandpa"],
  },
  tr: {
    female: ["Yelda"],
    male: ["Cem"],
  },
};

export function voiceBaseName(name: string): string {
  return name.replace(/\s*\(.*$/, "").trim();
}

/** Parse the output of `say -v ?`. Lines look like `Anna (German (Germany)) de_DE    # Hallo!`. */
export function parseSayVoices(stdout: string): InstalledVoice[] {
  const out: InstalledVoice[] = [];
  for (const line of stdout.split("\n")) {
    const m = line.match(/^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]{2,4})\s+#/);
    if (!m?.[1] || !m[2]) continue;
    out.push({ name: m[1].trim(), locale: m[2].replace("_", "-") });
  }
  return out;
}

export interface VoiceChoice {
  voice: InstalledVoice | null;
  /** False when no voice matches the selected language and gender. */
  exact: boolean;
}

/** Choose the best installed voice for a language and a gender. */
export function pickVoice(voices: readonly InstalledVoice[], lang: LanguageCode, gender: VoiceGender): VoiceChoice {
  const inLang = voices.filter((v) => v.locale.toLowerCase().split("-")[0] === lang);
  const find = (names: readonly string[]) => {
    for (const n of names) {
      const hit = inLang.find((v) => voiceBaseName(v.name).toLowerCase() === n.toLowerCase());
      if (hit) return hit;
    }
    return null;
  };
  const voice = find(PREFERRED[lang][gender]);
  return { voice, exact: voice !== null };
}
