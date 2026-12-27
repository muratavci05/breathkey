import type { LanguageCode } from "../core/language.ts";

type Options = { readonly prompt: string; readonly answers: readonly [string, string, string] };

export const QUESTION_IDS = ["pillow", "window", "break"] as const;
export type QuestionId = typeof QUESTION_IDS[number];
export type AnswerIndex = 0 | 1 | 2;

export const QUESTIONS: Record<QuestionId, Record<LanguageCode, Options>> = {
  pillow: {
    en: { prompt: "Would you like me to adjust your pillow?", answers: ["A little higher, please.", "A little lower, please.", "It's fine as it is."] },
    de: { prompt: "Soll ich Ihr Kissen anders hinlegen?", answers: ["Etwas höher, bitte.", "Etwas tiefer, bitte.", "So ist es gut."] },
    tr: { prompt: "Yastığınızın konumunu değiştireyim mi?", answers: ["Biraz yükseltin, lütfen.", "Biraz alçaltın, lütfen.", "Böyle iyi."] },
  },
  window: {
    en: { prompt: "Should I open or close the window?", answers: ["Open it, please.", "Close it, please.", "Leave it as it is, please."] },
    de: { prompt: "Soll ich das Fenster öffnen oder schließen?", answers: ["Bitte öffnen.", "Bitte schließen.", "Bitte so lassen."] },
    tr: { prompt: "Pencereyi açayım mı, kapatayım mı?", answers: ["Açın, lütfen.", "Kapatın, lütfen.", "Böyle kalsın, lütfen."] },
  },
  break: {
    en: { prompt: "Would you like to take a break?", answers: ["Yes, let's take a break.", "Let's carry on.", "Give me a moment, please."] },
    de: { prompt: "Möchten Sie eine Pause machen?", answers: ["Ja, machen wir eine Pause.", "Machen wir weiter.", "Einen Moment, bitte."] },
    tr: { prompt: "Biraz ara vermek ister misiniz?", answers: ["Evet, ara verelim.", "Devam edelim.", "Biraz bekleyin, lütfen."] },
  },
};

export function isQuestionId(value: string): value is QuestionId {
  return QUESTION_IDS.some((id) => id === value);
}
