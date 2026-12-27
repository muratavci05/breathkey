import type { CameraResolution } from "./source.ts";
import type { LanguageCode } from "../core/language.ts";
import { knownTranslation } from "../core/translation.ts";
import { pickVoice, type InstalledVoice, type VoiceGender } from "../core/voice.ts";

/** What the Electron preload exposes to the page. Absent when running in a plain browser. */
export interface BreathKeyConfig {
  apiKey: string;
  speed: "relaxed" | "standard" | "quick";
  /** How long the eyes stay closed for a press. */
  eyeHold: "short" | "standard" | "long";
  /** The writer's language. "auto" follows the computer's language until the person picks one. */
  language: LanguageCode | "auto";
  /** The language of buttons and status texts. "auto" uses the writer's language. */
  interfaceLanguage: LanguageCode | "auto";
  /** "auto" uses the writer's language for the partner too. */
  partnerLanguage: LanguageCode | "auto";
  /** Female or male voice for reading text aloud. */
  voiceGender: VoiceGender;
  soundFeedback: boolean;
  showPreview: boolean;
  cameraResolution: CameraResolution;
  /** Warm light frame around the interface so the screen can light the face in a dim room. */
  screenLight: "off" | "auto" | "soft" | "bright";
  /** Words learned from use, kept separately for each language. */
  learned: Partial<Record<LanguageCode, Record<string, number>>>;
  /** Overrides from the environment: "sim" selects the simulator. */
  source: "sdk" | "sim";
}

export interface BreathKeyBridge {
  getConfig(): Promise<BreathKeyConfig>;
  saveConfig(patch: Partial<BreathKeyConfig>): Promise<void>;
  /** Translate locally, or return null if translation is unavailable. */
  translate(text: string, from: LanguageCode, to: LanguageCode): Promise<string | null>;
  /** Load the translator and the voice before the first message needs them. */
  warmSpeech(from: LanguageCode, to: LanguageCode, gender: VoiceGender): Promise<void>;
  /** Prepare the current draft in local memory without playing it. */
  prepareSpeech(text: string, lang: LanguageCode, gender: VoiceGender): Promise<boolean>;
  /** Read text aloud in the language's voice of the chosen gender. */
  speak(text: string, lang: LanguageCode, gender: VoiceGender): Promise<boolean>;
  /** Which voice would be used, and whether it really has the wanted gender. */
  voiceInfo(lang: LanguageCode, gender: VoiceGender): Promise<{ name: string | null; exact: boolean }>;
  stopSpeaking(): Promise<void>;
  /** Ask macOS for camera access; resolves true when granted. */
  requestCamera(): Promise<boolean>;
  releaseCamera(): Promise<void>;
  /** Delete every file BreathKey stored (config, learned words). */
  eraseLocalData(): Promise<void>;
  /** Test panel: save a recording (derived numbers only, never video). Resolves to where it was saved, or null. */
  saveRecording(name: string, json: string): Promise<string | null>;
}

declare global {
  interface Window {
    breathkey?: BreathKeyBridge;
  }
}

export const DEFAULT_CONFIG: BreathKeyConfig = {
  apiKey: "",
  speed: "standard",
  eyeHold: "standard",
  language: "auto",
  interfaceLanguage: "auto",
  partnerLanguage: "auto",
  voiceGender: "female",
  soundFeedback: true,
  showPreview: true,
  cameraResolution: "1080p",
  screenLight: "auto",
  learned: {},
  source: "sdk",
};

function pickBrowserVoice(lang: LanguageCode, gender: VoiceGender): { voice: SpeechSynthesisVoice | null; exact: boolean } {
  if (!("speechSynthesis" in window)) return { voice: null, exact: false };
  const list = speechSynthesis.getVoices().filter((voice) => voice.localService);
  const installed: InstalledVoice[] = list.map((v) => ({ name: v.name, locale: v.lang.replace("_", "-") }));
  const choice = pickVoice(installed, lang, gender);
  const voice = list.find((v) => v.name === choice.voice?.name && v.lang.replace("_", "-") === choice.voice?.locale) ?? null;
  return { voice, exact: choice.exact };
}

/** Browser fallback used for design review and the simulator: config lives in memory. */
export function browserBridge(): BreathKeyBridge {
  let cfg: BreathKeyConfig = { ...DEFAULT_CONFIG, source: "sim" };
  return {
    getConfig: async () => cfg,
    saveConfig: async (patch) => {
      cfg = { ...cfg, ...patch };
    },
    translate: async (text, from, to) => knownTranslation(text, from, to),
    warmSpeech: async () => undefined,
    prepareSpeech: async () => false,
    speak: async (text, lang, gender) => {
      if (!("speechSynthesis" in window)) return false;
      speechSynthesis.cancel();
      if (text.trim() === "") return true;
      const u = new SpeechSynthesisUtterance(text);
      const { voice } = pickBrowserVoice(lang, gender);
      if (!voice) return false;
      u.voice = voice;
      u.lang = voice.lang;
      return new Promise((resolve) => {
        u.onend = () => resolve(true);
        u.onerror = (event) => resolve(event.error === "interrupted" || event.error === "canceled");
        speechSynthesis.speak(u);
      });
    },
    voiceInfo: async (lang, gender) => {
      const { voice, exact } = pickBrowserVoice(lang, gender);
      return { name: voice?.name ?? null, exact };
    },
    stopSpeaking: async () => {
      if ("speechSynthesis" in window) speechSynthesis.cancel();
    },
    requestCamera: async () => true,
    releaseCamera: async () => {},
    eraseLocalData: async () => {
      cfg = { ...DEFAULT_CONFIG, source: "sim" };
    },
    saveRecording: async (name, json) => {
      // In a plain browser the recording is offered as a download.
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return name;
    },
  };
}
