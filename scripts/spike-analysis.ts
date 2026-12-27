import { SDK_GATE } from "../research/respiration/gate.ts";
/**
 * Pure analysis of a spike recording (no I/O), so it can be tested on synthetic data.
 *
 * The recording carries ground truth: the moments the person was asked to take a deep breath
 * ("cues"). With it we can answer, on REAL camera signal:
 *   - does calibration work on this person's breathing?
 *   - how many cued deep breaths were caught, and how long after the cue (real recognition latency)?
 *   - were there presses that no cue asked for (false presses)?
 */
import { BreathSwitch } from "../research/respiration/breath-switch.ts";
import { Calibrator } from "../research/respiration/calibration.ts";
import { median } from "../research/respiration/dsp.ts";
import { SafetyGate } from "../src/core/gate.ts";

export interface Rec {
  tUs: number;
  value: number;
  arrivalMs: number;
  /** Test panel capture time on the same clock as its visual cues. */
  captureMs?: number;
  /** Actual app gate decision at arrival, recorded by the test panel. */
  gateOpen?: boolean;
}
export type ChannelName = "upper" | "lower";

export interface Recording {
  version: 2;
  /** Date.now() when the recording started. */
  startedAtMs: number;
  signal?: "sdk" | "sim";
  restEndMs?: number;
  /** Milliseconds after the start when the camera signal was first steady and valid. */
  readyAtMs: number;
  /** Milliseconds after the start of each cue. */
  cues: number[];
  /** Explicit normal-breathing interval after all test cues, when measured. */
  idleAfterMs?: { from: number; to: number };
  /** Which gesture each cue asked for (gesture sweeps); absent in older recordings. */
  cueLabels?: string[];
  rec: Record<ChannelName, Rec[]>;
  validations: Array<{ atMs: number; code: number }>;
}

export interface CueResult {
  cueMs: number;
  hit: boolean;
  /** Press time minus cue time. */
  latencyMs: number | null;
  /** True if this cue was one of the breaths used to calibrate (so not a fair test). */
  usedForCalibration: boolean;
}

export type ChannelReport =
  | { channel: ChannelName; usable: false; reason: string; samples: number }
  | {
      channel: ChannelName;
      usable: true;
      samples: number;
      sampleRateHz: number;
      /** Share of the samples that arrived while the app's safety gate was open (the rest would be ignored). */
      gateOpenFraction: number;
      /** Seconds of the 15 s resting phase during which the gate was open. */
      openRestSeconds: number;
      /** Sample gaps longer than 0.3 s: [start (s after recording start), length (s)]. */
      gaps: Array<[number, number]>;
      calibrated: boolean;
      calibration: string;
      threshold: number | null;
      restPeak: number | null;
      deepPeak: number | null;
      cues: CueResult[];
      hits: number;
      heldOutHits: number;
      heldOutCues: number;
      medianLatencyMs: number | null;
      /** Press times (s after start) that no cue asked for. */
      falsePresses: number[];
    };

export const CUE_WINDOW_MS = 7000;
export const CALIBRATION_CUES = 3;

export interface AnalysisOptions {
  /** Gate timing. Defaults to the real SDK's (about 12 s to settle after the first sample and after a disturbance). */
  gate?: Partial<import("../src/core/gate.ts").GateOptions>;
}

export function analyzeRecording(data: Recording, opts: AnalysisOptions = {}): ChannelReport[] {
  return (["upper", "lower"] as const).map((ch) => analyzeChannel(data, ch, opts.gate ?? SDK_GATE));
}

/** Capture-clock mapping and camera readiness shared by the replay reports. */
export function replayChannel(data: Recording, channel: ChannelName, gateOpts: Partial<import("../src/core/gate.ts").GateOptions> = SDK_GATE) {
  const r = data.rec[channel];
  // Same clock mapping the app uses: samples arrive in bursts, so place each by its own capture time.
  const offset = r.reduce((min, x) => Math.min(min, x.arrivalMs - x.tUs / 1000), Infinity);
  const wall = (x: Rec) => x.captureMs ?? (x.tUs / 1000 + offset - data.startedAtMs);

  // Replay the camera's validation reports through the app's real safety gate, in arrival order.
  const arrival = (x: Rec) => x.arrivalMs - data.startedAtMs;
  const open = r.map((sample) => sample.gateOpen ?? true);
  if (data.validations.length > 0) {
    const gate = new SafetyGate(gateOpts);
    const vals = [...data.validations].sort((a, b) => a.atMs - b.atMs);
    let vi = 0;
    r.forEach((x, i) => {
      const t = arrival(x);
      while (vi < vals.length && (vals[vi] as { atMs: number }).atMs <= t) {
        const v = vals[vi] as { atMs: number; code: number };
        gate.onValidation(v.code, v.atMs);
        vi++;
      }
      gate.onSample(t);
      open[i] = x.gateOpen ?? gate.isOpen(t);
    });
  }
  return { wall, arrival, open };
}

function analyzeChannel(data: Recording, channel: ChannelName, gateOpts: Partial<import("../src/core/gate.ts").GateOptions>): ChannelReport {
  const r = data.rec[channel];
  if (r.length < 50) return { channel, usable: false, reason: "the SDK delivered (almost) no samples for this trace", samples: r.length };
  if (data.cues.length === 0) return { channel, usable: false, reason: "the recording has no cues", samples: r.length };

  if (data.cueLabels?.some((label) => label !== "slow-deep")) {
    return { channel, usable: false, reason: "mixed gesture protocol; see the gesture and rhythm reports", samples: r.length };
  }
  const { wall, arrival, open } = replayChannel(data, channel, gateOpts);
  const gateOpenFraction = open.filter(Boolean).length / r.length;

  const dts = r.slice(1).map((x, i) => (x.tUs - (r[i] as Rec).tUs) / 1000);
  const gaps: Array<[number, number]> = [];
  r.slice(1).forEach((x, i) => {
    const dt = (x.tUs - (r[i] as Rec).tUs) / 1000;
    if (dt > 300) gaps.push([wall(r[i] as Rec) / 1000, dt / 1000]);
  });

  const firstCue = data.cues[0] as number;
  const restTo = Math.min(firstCue - 500, data.restEndMs ?? Infinity);
  const calCues = data.cues.slice(0, CALIBRATION_CUES);
  const cal = new Calibrator();
  cal.begin("rest");
  r.forEach((x, i) => {
    const w = wall(x);
    if (open[i] && w >= data.readyAtMs + 1000 && w < restTo) cal.push(x.tUs, x.value);
  });
  let openRest = 0;
  const restFrom = data.readyAtMs + 1000;
  r.forEach((x, i) => {
    const w = wall(x);
    if (open[i] && w >= restFrom && w < restTo) openRest++;
  });
  const sampleRateHz = 1000 / median(dts);
  const base = { channel, usable: true as const, samples: r.length, sampleRateHz, gateOpenFraction, openRestSeconds: openRest / sampleRateHz, gaps };
  const fail = (calibration: string): ChannelReport => ({
    ...base, calibrated: false, calibration, threshold: null, restPeak: null, deepPeak: null,
    cues: data.cues.map((cueMs, i) => ({ cueMs, hit: false, latencyMs: null, usedForCalibration: i < CALIBRATION_CUES })),
    hits: 0, heldOutHits: 0, heldOutCues: Math.max(0, data.cues.length - CALIBRATION_CUES), medianLatencyMs: null, falsePresses: [],
  });
  const restFail = cal.endRest();
  if (restFail) return fail(`rest phase failed (${restFail.reason}: ${restFail.detail})`);
  cal.begin("deep");
  const deepEnd = (calCues[calCues.length - 1] as number) + CUE_WINDOW_MS + 2000;
  r.forEach((x, i) => {
    const w = wall(x);
    if (open[i] && w >= firstCue - 500 && w < deepEnd) cal.push(x.tUs, x.value);
  });
  const res = cal.finish();
  if (!res.ok) return fail(`calibration refused (${res.reason}: ${res.detail})`);

  const sw = new BreathSwitch(Calibrator.toConfig(res));
  const presses: Array<{ captureMs: number; arrivalMs: number }> = [];
  r.forEach((x, i) => {
    sw.setGate(open[i] as boolean); // a closed gate suspends the detector, exactly as in the app
    if (open[i] && sw.push(x.tUs, x.value)) presses.push({ captureMs: wall(x), arrivalMs: arrival(x) });
  });

  const used = new Set<(typeof presses)[number]>();
  const cues: CueResult[] = data.cues.map((cueMs, i) => {
    const end = Math.min(cueMs + CUE_WINDOW_MS, data.cues[i + 1] ?? Infinity);
    const press = presses.find((p) => p.captureMs >= cueMs && p.captureMs < end && !used.has(p));
    if (press) used.add(press);
    return { cueMs, hit: press !== undefined, latencyMs: press ? press.arrivalMs - cueMs : null, usedForCalibration: i < CALIBRATION_CUES };
  });
  const held = cues.filter((c) => !c.usedForCalibration);
  const lat = held.flatMap((c) => (c.latencyMs === null ? [] : [c.latencyMs]));
  return {
    ...base,
    calibrated: true,
    calibration: `polarity ${res.polarity > 0 ? "+" : "-"}, threshold ${res.threshold.toFixed(3)}, rest peak ${res.restPeak.toFixed(3)}, weakest deep breath ${res.deepPeak.toFixed(3)}, separation ${res.separation.toFixed(2)}`,
    threshold: res.threshold,
    restPeak: res.restPeak,
    deepPeak: res.deepPeak,
    cues,
    hits: cues.filter((c) => c.hit).length,
    heldOutHits: held.filter((c) => c.hit).length,
    heldOutCues: held.length,
    medianLatencyMs: lat.length ? median(lat) : null,
    falsePresses: presses.filter((p) => !used.has(p)).map((p) => p.arrivalMs / 1000),
  };
}

export interface GestureStats {
  gesture: string;
  /** Per repetition: the largest swing from the resting median in the 8 s after the cue, in units of the resting 99th percentile. */
  ratios: number[];
  /** Per repetition: seconds from the cue to that largest swing. */
  peakDelays: number[];
  /** Per repetition: +1 if the swing went up, -1 if down. */
  signs: Array<1 | -1>;
  meanRatio: number;
  /** Repetitions whose swing was at least 2x the resting 99th percentile. */
  clear: number;
}

/**
 * Which cued gesture stands out most from resting breathing? Uses only samples taken while the app's gate
 * was open, and the resting phase before the first cue as the reference.
 */
export function analyzeGestures(data: Recording, gateOpts: Partial<import("../src/core/gate.ts").GateOptions> = SDK_GATE): { restP99: number; restMedian: number; gestures: GestureStats[] } | null {
  const r = data.rec.upper;
  const labels = data.cueLabels;
  if (r.length < 50 || !labels || labels.length !== data.cues.length || data.cues.length === 0) return null;
  const { wall, open } = replayChannel(data, "upper", gateOpts);
  const firstCue = data.cues[0] as number;
  const rest = r.filter((x, i) => open[i] && wall(x) >= data.readyAtMs + 1000 && wall(x) < firstCue - 500).map((x) => x.value);
  if (rest.length < 60) return null;
  const restMedian = median(rest);
  const abs = rest.map((v) => Math.abs(v - restMedian)).sort((a, b) => a - b);
  const restP99 = abs[Math.min(abs.length - 1, Math.floor(abs.length * 0.99))] as number;
  const byGesture = new Map<string, GestureStats>();
  data.cues.forEach((cue, i) => {
    const g = labels[i] as string;
    const seg = r.filter((x, k) => open[k] && wall(x) >= cue && wall(x) < cue + 8000);
    if (seg.length < 30) return;
    let best = seg[0] as Rec;
    for (const x of seg) if (Math.abs(x.value - restMedian) > Math.abs(best.value - restMedian)) best = x;
    const st = byGesture.get(g) ?? { gesture: g, ratios: [], peakDelays: [], signs: [], meanRatio: 0, clear: 0 };
    st.ratios.push(Math.abs(best.value - restMedian) / restP99);
    st.peakDelays.push((wall(best) - cue) / 1000);
    st.signs.push(best.value >= restMedian ? 1 : -1);
    byGesture.set(g, st);
  });
  const gestures = [...byGesture.values()].map((g) => ({ ...g, meanRatio: g.ratios.reduce((a, b) => a + b, 0) / g.ratios.length, clear: g.ratios.filter((x) => x >= 2).length }));
  return { restP99, restMedian, gestures };
}

/* ------------------------------------------------------------------------------------------ */
/* Rhythm analysis: does a change of breathing PATTERN stand out, even if single breaths do not? */

export interface RhythmFeatures {
  /** Standard deviation of the detrended window. */
  std: number;
  /** Share of the spectral power (0.1 to 1.5 Hz) that lies above 0.55 Hz (faster than 33 breaths a minute). */
  highRatio: number;
  /** Frequency of the strongest component, Hz. */
  domHz: number;
}

/** Features of one window of samples (uniformly spaced, `fs` per second). */
export function rhythmFeatures(values: number[], fs: number): RhythmFeatures {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  // remove mean and linear trend, then taper with a Hann window
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (i - (n - 1) / 2) ** 2;
    sxy += (i - (n - 1) / 2) * ((values[i] as number) - mean);
  }
  const slope = sxy / sxx;
  const x = values.map((v, i) => v - mean - slope * (i - (n - 1) / 2));
  const std = Math.sqrt(x.reduce((a, b) => a + b * b, 0) / n);
  const w = x.map((v, i) => v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))));
  let total = 0;
  let high = 0;
  let bestP = -1;
  let domHz = 0;
  for (let f = 0.1; f <= 1.5001; f += 0.02) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * f * i) / fs;
      re += (w[i] as number) * Math.cos(a);
      im -= (w[i] as number) * Math.sin(a);
    }
    const p = re * re + im * im;
    total += p;
    if (f >= 0.55) high += p;
    if (p > bestP) {
      bestP = p;
      domHz = f;
    }
  }
  return { std, highRatio: total > 0 ? high / total : 0, domHz };
}

export interface RhythmGesture {
  gesture: string;
  stdRatios: number[];
  highRatios: number[];
  domHz: number[];
  /** Repetitions whose high-frequency share exceeds the resting 95th percentile (breathing faster). */
  clearFast: number;
  /** Repetitions whose variability is under 40% of the resting median (breathing stopped or nearly). */
  clearStill: number;
}

const WINDOW_S = 8;

export function analyzeRhythm(data: Recording, gateOpts: Partial<import("../src/core/gate.ts").GateOptions> = SDK_GATE): {
  restStdMedian: number;
  restHighP95: number;
  restDomHz: number;
  restWindows: number;
  gestures: RhythmGesture[];
} | null {
  const r = data.rec.upper;
  const labels = data.cueLabels;
  if (r.length < 200 || !labels || labels.length !== data.cues.length || data.cues.length === 0) return null;
  const trace = replayChannel(data, "upper", gateOpts);
  const wall = (x: Rec) => trace.wall(x) / 1000;
  const fs = 1000 / median(r.slice(1).map((x, i) => (x.tUs - (r[i] as Rec).tUs) / 1000));
  const open = trace.open;
  const featuresAt = (from: number): RhythmFeatures | null => {
    const seg: number[] = [];
    let sawClosed = false;
    r.forEach((x, i) => {
      const t = wall(x);
      if (t >= from && t < from + WINDOW_S) {
        if (!open[i]) sawClosed = true;
        seg.push(x.value);
      }
    });
    if (sawClosed || seg.length < 0.9 * WINDOW_S * fs) return null;
    return rhythmFeatures(seg, fs);
  };
  const firstCue = (data.cues[0] as number) / 1000;
  const restFrom = data.readyAtMs / 1000 + 1;
  const rest: RhythmFeatures[] = [];
  for (let t = restFrom; t + WINDOW_S <= firstCue - 0.5; t += 1) {
    const f = featuresAt(t);
    if (f) rest.push(f);
  }
  if (rest.length < 5) return null;
  const restStd = median(rest.map((f) => f.std));
  const restHigh = rest.map((f) => f.highRatio).sort((a, b) => a - b);
  const restHighP95 = restHigh[Math.min(restHigh.length - 1, Math.floor(restHigh.length * 0.95))] as number;
  const byG = new Map<string, RhythmGesture>();
  data.cues.forEach((cue, i) => {
    const f = featuresAt(cue / 1000 + 0.5);
    if (!f) return;
    const g = byG.get(labels[i] as string) ?? { gesture: labels[i] as string, stdRatios: [], highRatios: [], domHz: [], clearFast: 0, clearStill: 0 };
    g.stdRatios.push(f.std / restStd);
    g.highRatios.push(f.highRatio);
    g.domHz.push(f.domHz);
    if (f.highRatio > restHighP95) g.clearFast++;
    if (f.std / restStd < 0.4) g.clearStill++;
    byG.set(g.gesture, g);
  });
  return { restStdMedian: restStd, restHighP95, restDomHz: median(rest.map((f) => f.domHz)), restWindows: rest.length, gestures: [...byG.values()] };
}
