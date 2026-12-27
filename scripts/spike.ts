import { SDK_GATE } from "../research/respiration/gate.ts";
/**
 * Hardware spike: records the REAL SmartSpectra breathing traces, with ground truth.
 *
 *   npm run spike                                   (asks for the key, hidden)
 *   BREATHKEY_API_KEY=... npm run spike -- --out recordings/me.json --cues 6
 *
 * Needs camera permission for the app running it (Terminal, iTerm, ...).
 * Only derived numbers are written. No video and no images are ever stored.
 *
 * With --benchmark, the recorder waits for a steady signal, then captures a quiet baseline,
 * twelve time-stamped cues and 45 more seconds of quiet breathing for evaluation.
 * A cue is a protocol marker. It does not measure when the person started breathing.
 */
import { execFile, execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { writePrivateFile } from "../src/main/config.ts";
import { SmartSpectraSDK, CameraSelection, breathingMetrics, ProcessingStatus } from "@smartspectra/node-sdk";
import { decodeMetrics } from "@smartspectra/node-sdk/messages";
import { SafetyGate, reasonFromValidationCode } from "../src/core/gate.ts";
import { median, percentile } from "../research/respiration/dsp.ts";
import { askForKey } from "./key-prompt.ts";
import { parseSayVoices, pickVoice } from "../src/core/voice.ts";
import type { LanguageCode } from "../src/core/language.ts";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};
const benchmark = args.includes("--benchmark");
const desiredCues = Number(arg("cues", benchmark ? "12" : "6"));
const cueCount = Number.isFinite(desiredCues) ? Math.max(3, Math.min(12, Math.round(desiredCues))) : 6;
const out = arg("out", "recordings/spike.json");
const langArg = arg("lang", "en");
const lang: LanguageCode = langArg === "tr" || langArg === "de" ? langArg : "en";
const sweep = args.includes("--sweep");
if (benchmark && sweep) {
  console.error("Choose either --benchmark or --sweep.");
  process.exit(2);
}

/**
 * Gesture sweep: which movement stands out most from resting breathing on THIS camera signal?
 * Each gesture is announced, then done three times on cue. "shrug" is only a diagnostic upper bound
 * (how large a chest-area movement can get); it is not a proposed switch.
 */
const GESTURES: Array<{ id: string; say: Record<LanguageCode, string> }> = [
  { id: "slow-deep", say: { en: "Next: a slow, deep breath in.", de: "Als Nächstes: langsam und tief einatmen.", tr: "Sıradaki: yavaş ve derin bir nefes al." } },
  { id: "fast-sniff", say: { en: "Next: a quick, strong breath in through the nose.", de: "Als Nächstes: schnell und kräftig durch die Nase einatmen.", tr: "Sıradaki: burnundan hızlı ve güçlü bir nefes çek." } },
  { id: "deep-hold", say: { en: "Next: a deep breath in, and hold it for three seconds.", de: "Als Nächstes: tief einatmen und drei Sekunden halten.", tr: "Sıradaki: derin nefes al ve üç saniye tut." } },
  { id: "chest-out", say: { en: "Next: puff your chest out as you breathe in, shoulders still.", de: "Als Nächstes: Brust beim Einatmen weiten, Schultern ruhig.", tr: "Sıradaki: nefes alırken göğsünü şişir, omuzların sabit kalsın." } },
  { id: "shrug", say: { en: "Last, a test: quickly lift both shoulders.", de: "Zuletzt ein Test: beide Schultern schnell hochziehen.", tr: "Son olarak bir test: iki omzunu hızlıca yukarı kaldır." } },
];
/**
 * Set 2: the trace may have lost the AMPLITUDE of single breaths but still carry the breathing RHYTHM,
 * so these gestures change the rhythm (fast), stop it (hold) or slow it (paced). Safe for a healthy person;
 * stop if you feel dizzy.
 */
const RHYTHM_GESTURES: Array<{ id: string; say: Record<LanguageCode, string> }> = [
  { id: "pant", say: { en: "Next: for about five seconds, breathe quickly and shallowly, like after running.", de: "Als Nächstes: etwa fünf Sekunden lang schnell und flach atmen, wie nach dem Laufen.", tr: "Sıradaki: yaklaşık beş saniye boyunca hızlı ve kısa nefesler al, koştuktan sonra gibi." } },
  { id: "hold8", say: { en: "Next: breathe in deeply and hold for eight seconds.", de: "Als Nächstes: tief einatmen und acht Sekunden halten.", tr: "Sıradaki: derin nefes al ve sekiz saniye tut." } },
  { id: "paced", say: { en: "Next: breathe very slowly, four seconds in, four seconds out.", de: "Als Nächstes: sehr langsam atmen, vier Sekunden ein, vier Sekunden aus.", tr: "Sıradaki: çok yavaş nefes al ve ver, dört saniye al, dört saniye ver." } },
];
const gestureSet = arg("set", "1") === "2" ? RHYTHM_GESTURES : GESTURES;
const REPS = 3;

/** Cues are spoken aloud (and printed), so they cannot be missed while you look at a self-view window. */
const SPOKEN: Record<LanguageCode, { ready: string; now: string; steady: string }> = {
  en: { ready: "Get ready", now: "Now", steady: "Signal ready. Breathe normally." },
  de: { ready: "Mach dich bereit", now: "Jetzt", steady: "Signal bereit. Atme normal." },
  tr: { ready: "Hazır ol", now: "Şimdi", steady: "Sinyal hazır. Normal nefes al." },
};
let sayVoice: string | null = null;
try {
  sayVoice = pickVoice(parseSayVoices(execFileSync("/usr/bin/say", ["-v", "?"], { encoding: "utf8" })), lang, "female").voice?.name ?? null;
} catch {
  sayVoice = null; // no speech available: the printed cue and the bell remain
}
function announce(text: string): void {
  const args = sayVoice ? ["-v", sayVoice, "--", text] : ["--", text];
  execFile("/usr/bin/say", args, () => undefined);
}

let apiKey = process.env.BREATHKEY_API_KEY;
if (!apiKey && process.stdin.isTTY) apiKey = (await askForKey()) ?? undefined;
if (!apiKey) {
  console.error("Set BREATHKEY_API_KEY, or run this in a terminal to be asked for the key. It is never written to disk by this script.");
  process.exit(2);
}

interface Rec {
  tUs: number;
  value: number;
  stable: boolean;
  arrivalMs: number;
}
const rec: Record<"upper" | "lower", Rec[]> = { upper: [], lower: [] };
const lastT = { upper: 0, lower: 0 };
const validations: Array<{ atMs: number; code: number }> = [];
const batches: Array<{ atMs: number; upper: number; lower: number }> = [];
const errors: string[] = [];
const cues: number[] = [];
const cueLabels: string[] = [];
const t0 = Date.now();
const num = (t: unknown) => (typeof t === "number" ? t : Number((t as { toNumber?: () => number })?.toNumber?.() ?? t));
const capture = new AbortController();
const sleep = (ms: number) => delay(ms, undefined, { signal: capture.signal });
let exitStatus = 0;
const cancel = () => {
  exitStatus = 130;
  capture.abort();
};
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
const hideKey = (message: string) => apiKey ? message.replaceAll(apiKey, "[redacted]") : message;

/** The app's own safety gate decides when the signal is good enough, so the recording starts only then. */
const gate = new SafetyGate(SDK_GATE);
let lastReported = "";
let lastReportAt = 0;

const sdk = new SmartSpectraSDK({ apiKey, requestedMetrics: [...breathingMetrics], enableTelemetry: false });
sdk.on("validationStatus", (code) => {
  gate.onValidation(code, Date.now() - t0);
  validations.push({ atMs: Date.now() - t0, code });
  const reason = reasonFromValidationCode(code);
  const now = Date.now();
  // Tell the person what the camera complains about, at most every 2 s, never repeating the same thing.
  if (reason !== "ok" && reason !== lastReported && now - lastReportAt > 2000) {
    console.log(`  camera: ${reason}`);
    lastReported = reason;
    lastReportAt = now;
  } else if (reason === "ok" && lastReported !== "") {
    lastReported = "";
  }
});
sdk.on("error", (code, message) => {
  errors.push(`${code}: ${hideKey(message)}`);
  // 2 = authentication failed, 4 = credits exhausted: nothing useful can be recorded, stop now.
  if (code === 2 || code === 4) {
    console.error(
      code === 2
        ? "\nAuthentication failed (HTTP 401). The API key is missing or invalid: copy it again from physiology.presagetech.com and check it has no spaces or placeholder text."
        : "\nCredits exhausted for this API key.",
    );
    exitStatus = 3;
    capture.abort();
  }
});
sdk.on("metrics", (buf) => {
  if (capture.signal.aborted) return;
  let m: ReturnType<typeof decodeMetrics>;
  try {
    m = decodeMetrics(buf);
  } catch {
    errors.push("The SDK delivered unreadable metrics.");
    exitStatus = 1;
    capture.abort();
    return;
  }
  const now = Date.now();
  let nu = 0;
  let nl = 0;
  for (const ch of ["upper", "lower"] as const) {
    const arr = (ch === "upper" ? m.breathing?.upperTrace : m.breathing?.lowerTrace) ?? [];
    for (const x of arr) {
      const tUs = num(x.timestamp);
      if (!Number.isFinite(tUs) || tUs <= lastT[ch] || typeof x.value !== "number" || !Number.isFinite(x.value)) continue;
      lastT[ch] = tUs;
      rec[ch].push({ tUs, value: x.value, stable: !!x.stable, arrivalMs: now });
      gate.onSample(now - t0);
      if (ch === "upper") nu++;
      else nl++;
    }
  }
  batches.push({ atMs: now - t0, upper: nu, lower: nl });
});

console.log("Starting the camera. Sit so your face AND your chest and shoulders are in view, in an even light.");
let readyAtMs = -1;
let idleAfterMs: { from: number; to: number } | undefined;
try {
  sdk.useCamera(CameraSelection.default);
  sdk.start();

  // Wait for a valid, steady signal before announcing the reference interval.
  let okSince = 0;
  const waitStart = Date.now();
  while (Date.now() - waitStart < 90_000) {
    await sleep(200);
    const now = Date.now();
    const flowing = gate.isOpen(now - t0);
    if (!flowing) okSince = 0;
    else if (okSince === 0) okSince = now;
    else if (now - okSince >= 5000) {
      readyAtMs = Date.now() - t0;
      break;
    }
  }
  if (readyAtMs < 0) console.log("\nThe signal never became steady within 90 s. Saving what was captured; the analysis will tell you what is missing.");
  else {
    const REST_MS = benchmark ? 25_000 : 15_000;
    const CUE_GAP_MS = 10_000;
    console.log(`\nSignal is steady. Step 1: breathe normally for ${REST_MS / 1000} seconds.`);
    announce(SPOKEN[lang].steady);
    const WARN_MS = 3000;
    const cueNow = (label: string, text: string) => {
      cues.push(Date.now() - t0);
      cueLabels.push(label);
      announce(SPOKEN[lang].now);
      process.stdout.write("\u0007");
      console.log(text);
    };
    if (!sweep) {
      const instruction = {
        en: "At each now, take one comfortable, deliberate deeper breath, then return to normal breathing.",
        de: "Bei jedem Jetzt einmal bewusst und angenehm tiefer einatmen, danach normal weiteratmen.",
        tr: "Her şimdi komutunda bir kez rahatça, normalden derin nefes al. Sonra normal nefesine dön.",
      }[lang];
      console.log(instruction);
      await sleep(REST_MS - WARN_MS);
      for (let i = 1; i <= cueCount; i++) {
        announce(i === 1 ? instruction : SPOKEN[lang].ready);
        await sleep(WARN_MS);
        cueNow("slow-deep", `  >>> ${i}/${cueCount}  BREATHE IN NOW  (one comfortable, deliberate breath; then breathe normally)`);
        await sleep(CUE_GAP_MS - WARN_MS);
      }
      await sleep(WARN_MS);
      if (benchmark) {
        console.log("The cues are finished. Breathe normally for 45 seconds.");
        announce(SPOKEN[lang].steady);
        await sleep(2500);
        const from = Date.now() - t0;
        await sleep(45_000);
        idleAfterMs = { from, to: Date.now() - t0 };
      }
    } else {
      await sleep(REST_MS);
      for (const g of gestureSet) {
        console.log(`\n  === ${g.id}: ${g.say.en}`);
        announce(g.say[lang]);
        await sleep(7000); // time to listen and get ready
        for (let i = 1; i <= REPS; i++) {
          announce(SPOKEN[lang].ready);
          await sleep(WARN_MS);
          cueNow(g.id, `  >>> ${g.id} ${i}/${REPS}  NOW`);
          await sleep((gestureSet === RHYTHM_GESTURES ? 12_000 : CUE_GAP_MS) - WARN_MS); // rhythm gestures last longer
        }
      }
      await sleep(WARN_MS);
    }
  }
} catch (error) {
  if (!capture.signal.aborted) {
    errors.push(hideKey(error instanceof Error ? error.message : String(error)));
    exitStatus = 1;
  }
} finally {
  try {
    await sdk.stopAsync();
  } catch (error) {
    errors.push(hideKey(error instanceof Error ? error.message : String(error)));
  } finally {
    await sdk.destroy().catch((error: unknown) => {
      errors.push(hideKey(error instanceof Error ? error.message : String(error)));
    });
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}

function stats(name: string, r: Rec[]) {
  if (r.length < 3) return console.log(`${name}: ${r.length} samples (nothing usable)`);
  const dts = r.slice(1).map((x, i) => (x.tUs - (r[i] as Rec).tUs) / 1000);
  const delays = r.map((x) => x.arrivalMs - x.tUs / 1000);
  const vals = r.map((x) => x.value);
  console.log(`\n${name}`);
  console.log(`  samples ${r.length}   median interval ${median(dts).toFixed(1)} ms (${(1000 / median(dts)).toFixed(1)} Hz)   p95 interval ${percentile(dts, 0.95).toFixed(1)} ms`);
  console.log(`  arrival delay (capture to our callback): median ${median(delays).toFixed(0)} ms, p95 ${percentile(delays, 0.95).toFixed(0)} ms, spread ${(percentile(delays, 0.95) - percentile(delays, 0.05)).toFixed(0)} ms`);
  console.log(`  stable fraction ${(r.filter((x) => x.stable).length / r.length).toFixed(2)}   value p5..p95 ${percentile(vals, 0.05).toFixed(2)} .. ${percentile(vals, 0.95).toFixed(2)}`);
}
console.log(`\nFinal processing status: ${sdk.processingStatus} (running is ${ProcessingStatus.kRunning})`);
console.log(`Signal first steady ${readyAtMs < 0 ? "never" : `${(readyAtMs / 1000).toFixed(1)} s after start`}; ${cues.length} cues recorded.`);
stats("UPPER (chest) trace", rec.upper);
stats("LOWER (abdomen) trace", rec.lower);
const hist = new Map<number, number>();
for (const v of validations) hist.set(v.code, (hist.get(v.code) ?? 0) + 1);
console.log(`validation codes (code: count): ${[...hist].map(([c, n]) => `${c}: ${n}`).join(", ") || "none"}`);
if (errors.length) console.log(`errors: ${errors.join(" | ")}`);

writePrivateFile(out, JSON.stringify({ version: 2, startedAtMs: t0, readyAtMs, cues, cueLabels, idleAfterMs, rec, validations, batches }));
console.log(`\nSaved derived numbers only (no video): ${out}`);
console.log(`Next: npm run analyze -- ${out}`);
process.exitCode = exitStatus;
