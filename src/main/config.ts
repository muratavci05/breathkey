import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_CONFIG, type BreathKeyConfig } from "../app/bridge.ts";
import { LIGHT_MODES } from "../core/screen-light.ts";
import { LANGUAGE_CODES, isLanguageCode } from "../lang/index.ts";

type StoredSettings = Omit<BreathKeyConfig, "source">;
const { source: _source, ...defaults } = DEFAULT_CONFIG;
void _source;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readLearned(value: Record<string, unknown>): StoredSettings["learned"] {
  const learned: StoredSettings["learned"] = {};
  for (const language of LANGUAGE_CODES) {
    const words = object(value[language]);
    if (!words) continue;
    learned[language] = Object.fromEntries(Object.entries(words).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
    ));
  }
  return learned;
}

function settings(value: unknown, fallback: StoredSettings): StoredSettings {
  const cfg = object(value);
  if (!cfg) return fallback;
  const { apiKey, speed, eyeHold, language, interfaceLanguage, partnerLanguage, voiceGender, soundFeedback, showPreview, cameraResolution, screenLight } = cfg;
  const learned = object(cfg.learned);
  const oldWords = object(cfg.learnedWords);
  return {
    apiKey: typeof apiKey === "string" ? apiKey.trim() : fallback.apiKey,
    speed: speed === "relaxed" || speed === "quick" || speed === "standard" ? speed : fallback.speed,
    eyeHold: eyeHold === "short" || eyeHold === "standard" || eyeHold === "long" ? eyeHold : fallback.eyeHold,
    language: isLanguageCode(language) || language === "auto" ? language : fallback.language,
    interfaceLanguage: isLanguageCode(interfaceLanguage) || interfaceLanguage === "auto" ? interfaceLanguage : fallback.interfaceLanguage,
    partnerLanguage: isLanguageCode(partnerLanguage) || partnerLanguage === "auto" ? partnerLanguage : fallback.partnerLanguage,
    voiceGender: voiceGender === "female" || voiceGender === "male" ? voiceGender : fallback.voiceGender,
    soundFeedback: typeof soundFeedback === "boolean" ? soundFeedback : fallback.soundFeedback,
    showPreview: typeof showPreview === "boolean" ? showPreview : fallback.showPreview,
    cameraResolution: cameraResolution === "720p" || cameraResolution === "1080p" ? cameraResolution : fallback.cameraResolution,
    screenLight: LIGHT_MODES.find((mode) => mode === screenLight) ?? fallback.screenLight,
    learned: learned ? readLearned(learned) : oldWords ? readLearned({ en: oldWords }) : fallback.learned,
  };
}

function read(path: string): StoredSettings {
  try {
    return settings(JSON.parse(readFileSync(path, "utf8")), defaults);
  } catch {
    return defaults;
  }
}

export function loadConfig(path: string, env: NodeJS.ProcessEnv): BreathKeyConfig {
  const stored = read(path);
  return { ...stored, apiKey: env.BREATHKEY_API_KEY?.trim() || stored.apiKey, source: env.BREATHKEY_SOURCE === "sim" ? "sim" : "sdk" };
}

/** Write and rename in the same directory so a failed write cannot damage existing settings. */
export function writePrivateFile(path: string, data: string): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(parent, ".breathkey-"));
  const file = join(temp, "data");
  try {
    writeFileSync(file, data, { mode: 0o600, flag: "wx" });
    renameSync(file, path);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function saveConfig(path: string, patch: unknown): void {
  writePrivateFile(path, JSON.stringify(settings(patch, read(path)), null, 2));
}
