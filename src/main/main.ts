import { app, BrowserWindow, dialog, ipcMain, session, systemPreferences } from "electron";
import { execFile, type ChildProcess } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadConfig, saveConfig, writePrivateFile } from "./config.ts";
import { AppleHelper } from "./apple-helper.ts";
import { LocalTranslation } from "./local-translation.ts";
import { SpeechPreparation } from "./speech-preparation.ts";
import { runSmoke } from "./smoke.ts";
import { startSupertonic } from "./supertonic.ts";
import { trackSessions, type SessionTracker } from "./sdk-shutdown.ts";
import { isLanguageCode } from "../lang/index.ts";
import { parseSayVoices, pickVoice, voiceBaseName, type InstalledVoice, type VoiceGender } from "../core/voice.ts";
import type { LanguageCode } from "../core/language.ts";

const require = createRequire(import.meta.url);

const APP_PAGE = join(import.meta.dirname, "index.html");
const appleHelper = new AppleHelper(join(import.meta.dirname, "translate"));
const translation = new LocalTranslation(appleHelper);
const APP_URL = pathToFileURL(APP_PAGE).href;
const trustedContents = new Set<number>();
const cameraAllowed = new Set<number>();
const selfTest = process.env.BREATHKEY_SELFTEST === "1";
/** Time before reporting a slow native teardown. */
const SDK_SHUTDOWN_WAIT_MS = 5000;
let sdkSessions: SessionTracker | null = null;
let smokeExitCode = 1;
if (selfTest) {
  const profile = mkdtempSync(join(tmpdir(), "breathkey-smoke-"));
  app.setPath("userData", profile);
  process.on("exit", () => {
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch (error) {
      console.error("Could not remove the temporary smoke-test profile.", error);
    }
  });
}

const configPath = () => join(app.getPath("userData"), "config.json");
const recordingsDir = () => join(app.getPath("userData"), "recordings");

function isAppPage(url?: string): boolean {
  return url?.split("#", 1)[0] === APP_URL;
}

function handle<Args extends unknown[], Result>(channel: string, listener: (contentsId: number, ...args: Args) => Result): void {
  ipcMain.handle(channel, ({ sender, senderFrame }, ...args: Args) => {
    if (!trustedContents.has(sender.id) || !senderFrame || senderFrame.parent || !isAppPage(senderFrame.url)) {
      throw new Error("BreathKey messages must come from the app's main page.");
    }
    return listener(sender.id, ...args);
  });
}

let speech: ChildProcess | null = null;

let voices: Promise<InstalledVoice[]> | null = null;

/** The voices installed on this Mac, read once from `say -v ?`. */
function installedVoices(): Promise<InstalledVoice[]> {
  voices ??= new Promise((resolve) => {
    execFile("/usr/bin/say", ["-v", "?"], { timeout: 5000 }, (err, stdout) => resolve(err ? [] : parseSayVoices(String(stdout))));
  });
  return voices;
}

interface SpeechCommand {
  name: string;
  program: string;
  args: string[];
  render?: { style: "F1" | "M1"; lang: "de" | "tr" };
  /** A macOS voice that can be rendered in memory before it is needed. */
  system?: { voice: string; locale: string };
}

let supertonic: ReturnType<typeof startSupertonic> | undefined;
let supertonicBusy = false;
const preparation = new SpeechPreparation(() => {
  // A stale preview must never hold a confirmed message behind it. System voices render in a moment.
  if (supertonicBusy) void supertonic?.stop().catch((error: unknown) => console.warn("Could not stop superseded speech synthesis.", error));
});

function warmSupertonic(voice: SpeechCommand): NonNullable<typeof supertonic> {
  if (!supertonic?.running) supertonic = startSupertonic(voice.program, voice.args);
  return supertonic;
}

function findEspeak(): string | null {
  for (const program of ["/opt/homebrew/bin/espeak-ng", "/usr/local/bin/espeak-ng"]) {
    try {
      accessSync(program, constants.X_OK);
      return program;
    } catch {
      continue;
    }
  }
  return null;
}

function findSupertonicVoice(lang: "de" | "tr", gender: VoiceGender): SpeechCommand | null {
  const root = join(app.getPath("appData"), "BreathKey", "speech");
  const program = join(root, "venv", "bin", "python");
  const model = join(root, "model");
  const helper = join(import.meta.dirname, "supertonic-voice.py");
  const style = gender === "male" ? "M1" : "F1";
  try {
    accessSync(program, constants.X_OK);
    accessSync(helper, constants.R_OK);
    accessSync(join(model, "voice_styles", style + ".json"), constants.R_OK);
    for (const file of ["tts.json", "unicode_indexer.json", "duration_predictor.onnx",
      "text_encoder.onnx", "vector_estimator.onnx", "vocoder.onnx"]) {
      accessSync(join(model, "onnx", file), constants.R_OK);
    }
  } catch {
    return null;
  }
  return { name: "Supertonic 3", program, args: [helper, model], render: { style, lang } };
}

async function chooseVoice(lang: LanguageCode, gender: VoiceGender): Promise<SpeechCommand | null> {
  if (lang === "de" || lang === "tr") {
    const localVoice = findSupertonicVoice(lang, gender);
    if (localVoice) return localVoice;
  }
  return chooseSystemVoice(lang, gender);
}

async function chooseSystemVoice(lang: LanguageCode, gender: VoiceGender): Promise<SpeechCommand | null> {
  const { voice } = pickVoice(await installedVoices(), lang, gender);
  if (voice) {
    const name = voiceBaseName(voice.name);
    return { name, program: "/usr/bin/say", args: ["-v", voice.name, "-f", "-"], system: { voice: name, locale: voice.locale } };
  }
  const program = findEspeak();
  if (!program) return null;
  const variant = gender === "male" ? "m3" : "f3";
  return { name: "eSpeak NG", program, args: ["-v", `${lang}+${variant}`, "-b", "1", "--stdin"] };
}

let speakSeq = 0;

const cleanSpeech = (text: string) => text.replace(/[\u0000-\u001f]/g, " ").trim();

/** How to render a text in memory, or null for a voice that can only be played directly. */
function localSpeech(text: string, voice: SpeechCommand) {
  const { render, system } = voice;
  if (render) {
    return {
      key: JSON.stringify([render.lang, render.style, text]),
      render: async () => {
        supertonicBusy = true;
        try {
          return await warmSupertonic(voice).render({ text, ...render });
        } finally {
          supertonicBusy = false;
        }
      },
    };
  }
  return system ? {
    key: JSON.stringify([system.locale, system.voice, text]),
    render: () => appleHelper.speech(text, system.voice, system.locale),
  } : null;
}

/** Load the translator and the voice while the writer sets up, not when the first message is due. */
async function warmSpeech(from: LanguageCode, to: LanguageCode, gender: VoiceGender): Promise<void> {
  translation.warm(from, to);
  const voice = await chooseVoice(to, gender);
  if (voice?.render) warmSupertonic(voice);
  else if (voice?.system) await appleHelper.speech("OK", voice.system.voice, voice.system.locale);
}

async function prepareSpeech(text: string, lang: LanguageCode, gender: VoiceGender): Promise<boolean> {
  const clean = cleanSpeech(text);
  const voice = clean ? await chooseVoice(lang, gender) : null;
  const input = voice && localSpeech(clean, voice);
  if (!input) {
    preparation.clear();
    return false;
  }
  return Boolean(await preparation.prepare(input.key, input.render));
}

async function speak(text: string, lang: LanguageCode, gender: VoiceGender): Promise<boolean> {
  stopSpeaking();
  const mine = speakSeq;
  const clean = cleanSpeech(text);
  if (!clean) return true;
  const voice = await chooseVoice(lang, gender);
  if (mine !== speakSeq) return true;
  if (!voice) return false;
  const input = localSpeech(clean, voice);
  if (!input) return runSpeech(voice.program, voice.args, clean);

  const approvedAt = performance.now();
  const audio = await preparation.confirm(input.key, input.render, () => mine === speakSeq);
  if (mine !== speakSeq) return true;
  if (audio) {
    console.info(`[BreathKey] confirmed audio ready after ${Math.round(performance.now() - approvedAt)} ms`);
    if (await playAudio(audio).catch(() => false)) return true;
  }
  if (mine !== speakSeq) return true;
  const fallback = await chooseSystemVoice(lang, gender);
  if (mine !== speakSeq) return true;
  if (!fallback) return false;
  console.info(`[BreathKey] local speech fallback: ${lang}`);
  return runSpeech(fallback.program, fallback.args, clean);
}

async function playAudio(audio: Buffer): Promise<boolean> {
  // Audio is written only once the writer has confirmed playback. afplay needs a file.
  const dir = mkdtempSync(join(tmpdir(), "breathkey-speech-"));
  const wav = join(dir, "speech.wav");
  try {
    writeFileSync(wav, audio, { mode: 0o600 });
    return await runSpeech("/usr/bin/afplay", [wav]);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.error("Could not remove temporary speech audio.", error);
    }
  }
}

function runSpeech(program: string, args: string[], input?: string): Promise<boolean> {
  const mine = speakSeq;
  return new Promise((resolve) => {
    const child = execFile(program, args, { timeout: 180_000 }, (error) => {
      if (speech === child) speech = null;
      resolve(!error || mine !== speakSeq);
    });
    speech = child;
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

function stopSpeaking(): void {
  speakSeq++;
  speech?.kill();
  speech = null;
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0a0d12",
    titleBarStyle: "hiddenInset",
    show: false,
    webPreferences: {
      // The SmartSpectra preload exposes the camera/metrics bridge; ours (below) exposes app features.
      preload: require.resolve("@smartspectra/node-sdk/preload"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Setup and scanning must not freeze when another window covers the keyboard for a moment.
      backgroundThrottling: false,
    },
  });
  const contents = win.webContents;
  const contentsId = contents.id;
  // The page's warnings, errors and its own diagnostic lines also go to the terminal that started the app.
  contents.on("console-message", (details) => {
    const { level, message } = details;
    if (level === "warning" || level === "error" || message.startsWith("[BreathKey]")) {
      console.log(`[page ${level}] ${message}`);
    }
  });
  trustedContents.add(contentsId);
  contents.once("destroyed", () => {
    cameraAllowed.delete(contentsId);
    translation.clear();
    preparation.clear();
    trustedContents.delete(contentsId);
  });
  let recovered = false;
  const loadPage = () => {
    void win.loadFile(APP_PAGE).catch((error: unknown) => {
      console.error("BreathKey could not load its app page.", error);
      if (selfTest) finishSmoke(1);
      else if (!win.isDestroyed()) dialog.showErrorBox("BreathKey", "The app could not start. Reopen BreathKey to try again.");
    });
  };
  if (!selfTest) win.once("ready-to-show", () => win.show());
  contents.on("render-process-gone", (_event, details) => {
    cameraAllowed.delete(contentsId);
    translation.clear();
    preparation.clear();
    stopSpeaking();
    console.error("BreathKey renderer stopped.", details.reason);
    if (selfTest) finishSmoke(1);
    else if (!win.isDestroyed() && !recovered) {
      recovered = true;
      loadPage();
    } else if (!win.isDestroyed()) {
      dialog.showErrorBox("BreathKey", "The app stopped again. Reopen BreathKey to try again.");
      win.close();
    }
  });
  if (selfTest) contents.once("did-finish-load", () => runSmoke(contents, finishSmoke));
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());

  const { bindSmartSpectraIpc } = require("@smartspectra/node-sdk/main") as typeof import("@smartspectra/node-sdk/main");
  bindSmartSpectraIpc(win);
  loadPage();
  return win;
}

app.whenReady().then(() => {
  // Must wrap the SDK class before the first window can start a session.
  const sdkMain = require("@smartspectra/node-sdk/main") as typeof import("@smartspectra/node-sdk/main");
  sdkSessions = trackSessions(sdkMain.SmartSpectraSDK as unknown as Parameters<typeof trackSessions>[0]);
  // Our preload runs alongside the SDK's.
  session.defaultSession.registerPreloadScript({ type: "frame", filePath: join(import.meta.dirname, "preload.cjs") });
  // Camera permission belongs to the current app window and its main frame.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = "mediaTypes" in details ? details.mediaTypes : undefined;
    callback(permission === "media" && cameraAllowed.has(contents.id) && details.isMainFrame &&
      isAppPage(details.requestingUrl) && types?.length === 1 && types[0] === "video");
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === "media" && contents !== null && cameraAllowed.has(contents.id) && details.isMainFrame &&
    details.mediaType === "video" && isAppPage(details.requestingUrl ?? contents.getURL()));

  handle("bk:getConfig", () => loadConfig(configPath(), process.env));
  handle("bk:saveConfig", (_id, patch: unknown) => saveConfig(configPath(), patch));
  handle("bk:translate", (_id, text: unknown, from: unknown, to: unknown) => {
    if (typeof text !== "string" || text.length > 4000 || !isLanguageCode(from) || !isLanguageCode(to)) return null;
    return translation.translate(text, from, to);
  });
  handle("bk:warmSpeech", (_id, from: unknown, to: unknown, gender: unknown) => {
    if (isLanguageCode(from) && isLanguageCode(to)) return warmSpeech(from, to, gender === "male" ? "male" : "female");
  });
  handle("bk:prepareSpeech", (_id, text: unknown, lang: unknown, gender: unknown) => {
    if (typeof text !== "string" || !isLanguageCode(lang)) return false;
    return prepareSpeech(text.length > 1000 ? "" : text, lang, gender === "male" ? "male" : "female");
  });
  handle("bk:speak", (_id, text: unknown, lang: unknown, gender: unknown) => {
    if (typeof text !== "string" || !isLanguageCode(lang)) return false;
    return speak(text, lang, gender === "male" ? "male" : "female");
  });
  handle("bk:voiceInfo", async (_id, lang: unknown, gender: unknown) => {
    if (!isLanguageCode(lang)) return { name: null, exact: false };
    const voice = await chooseVoice(lang, gender === "male" ? "male" : "female");
    if (voice?.render) warmSupertonic(voice);
    return { name: voice?.name ?? null, exact: voice !== null };
  });
  handle("bk:stopSpeaking", () => stopSpeaking());
  handle("bk:requestCamera", async (id) => {
    if (quitRequested || !(await (sdkSessions?.settled(SDK_SHUTDOWN_WAIT_MS) ?? Promise.resolve(true)))) return false;
    const granted = process.platform !== "darwin" || await systemPreferences.askForMediaAccess("camera");
    if (granted && trustedContents.has(id)) cameraAllowed.add(id);
    return granted;
  });
  handle("bk:releaseCamera", async (id) => {
    cameraAllowed.delete(id);
    translation.clear();
    preparation.clear();
    if (sdkSessions && !await sdkSessions.settled(SDK_SHUTDOWN_WAIT_MS)) {
      throw new Error("The native camera session is still closing.");
    }
  });
  handle("bk:eraseLocalData", () => {
    translation.clear();
    preparation.clear();
    rmSync(configPath(), { force: true });
    rmSync(recordingsDir(), { recursive: true, force: true });
  });
  handle("bk:saveRecording", (_id, name: unknown, json: unknown) => {
    if (typeof name !== "string" || !/^[A-Za-z0-9._-]{1,80}\.json$/.test(name) || name.startsWith(".")) return null;
    if (typeof json !== "string" || Buffer.byteLength(json) > 20 * 1024 * 1024) return null;
    try {
      const data: unknown = JSON.parse(json);
      if (typeof data !== "object" || data === null || !("version" in data) || data.version !== 2) return null;
      const file = join(recordingsDir(), name);
      writePrivateFile(file, json);
      return file;
    } catch {
      return null;
    }
  });

  createWindow();
  app.on("activate", () => {
    if (!quitRequested && BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error: unknown) => {
  console.error("BreathKey could not initialize.", error);
  app.exit(1);
});

function finishSmoke(code: number): void {
  if (quitRequested) return;
  smokeExitCode = code;
  app.quit();
}

// Native callbacks must finish before tearing down Electron's JS runtime.
let quitApproved = false;
let quitRequested = false;
app.on("before-quit", (event) => {
  if (quitApproved) return;
  event.preventDefault();
  if (quitRequested) return;
  quitRequested = true;
  stopSpeaking();
  translation.clear();
  preparation.clear();
  appleHelper.stop();
  // Closing the windows closes their SDK connections, which destroys their sessions.
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  const speechClosed = supertonic?.stop().catch((error: unknown) => console.error("Speech worker shutdown failed.", error));
  void (async () => {
    while (sdkSessions && !await sdkSessions.settled(SDK_SHUTDOWN_WAIT_MS)) {
      console.warn("Waiting for the camera SDK to release its native resources.");
    }
    await speechClosed;
    quitApproved = true;
    if (selfTest) app.exit(smokeExitCode);
    else app.quit();
  })();
});

app.on("window-all-closed", () => {
  stopSpeaking();
  app.quit();
});

app.on("quit", () => {
  void supertonic?.stop();
});
