import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeRecording, replayChannel, type Recording, type Rec } from "../scripts/spike-analysis.ts";
import { SyntheticBreath } from "../research/respiration/synthetic.ts";

const START = 1_800_000_000_000;

/** A fake spike recording: 30 Hz trace, bursty arrival, cues at known moments, optional dropout. */
function fakeRecording(opts: { dropout?: [number, number]; seed?: number; cues?: number[] } = {}): Recording {
  const fs = 30;
  const gen = new SyntheticBreath({ seed: opts.seed ?? 5, fs, offset: 0 });
  const cues = opts.cues ?? [18000, 28000, 38000, 48000, 58000, 68000];
  const upper: Rec[] = [];
  const readyAtMs = 3000;
  const base = Math.round(START * 1000);
  let next = 0;
  for (let i = 0; i < fs * 80; i++) {
    const tMs = (i / fs) * 1000;
    if (next < cues.length && tMs >= (cues[next] as number)) {
      gen.injectDeepBreath();
      next++;
    }
    const s = gen.next();
    const inGap = opts.dropout && tMs >= opts.dropout[0] && tMs < opts.dropout[1];
    // arrival: 40 ms after capture, delivered in ~100 ms bursts like the real SDK
    if (!inGap && tMs >= readyAtMs) upper.push({ tUs: base + s.tUs, value: s.value, arrivalMs: START + Math.ceil((tMs + 40) / 100) * 100 });
  }
  return { version: 2, startedAtMs: START, readyAtMs, cues, rec: { upper, lower: [] }, validations: [] };
}

test("calibrates on a recording and catches every cued breath with no false presses", () => {
  const [upper, lower] = analyzeRecording(fakeRecording(), { gate: { warmupMs: 2000 } });
  assert.ok(upper?.usable);
  if (!upper?.usable) return;
  assert.ok(upper.calibrated, upper.calibration);
  assert.equal(upper.hits, 6);
  assert.equal(upper.heldOutHits, 3);
  assert.deepEqual(upper.falsePresses, []);
  assert.ok(upper.sampleRateHz > 28 && upper.sampleRateHz < 32);
  const lat = upper.medianLatencyMs ?? -1;
  assert.ok(lat > 200 && lat < 6000, `latency ${lat}`);
  assert.equal(lower?.usable, false, "an empty trace is reported as unusable, not as an error");
});

test("a dropout of the signal (chest not visible) costs those cues but never causes a false press", () => {
  const [upper] = analyzeRecording(fakeRecording({ dropout: [30000, 52000] }));
  assert.ok(upper?.usable);
  if (!upper?.usable) return;
  assert.ok(upper.gaps.some(([start, len]) => start > 29 && start < 31 && len > 20), "the gap is reported");
  const lost = upper.cues.filter((c) => c.cueMs > 30000 && c.cueMs < 52000);
  assert.ok(lost.length >= 2 && lost.every((c) => !c.hit));
  assert.deepEqual(upper.falsePresses, []);
});

test("a recording without a usable rest phase is reported, not crashed on", () => {
  const rec = fakeRecording();
  rec.readyAtMs = 60000; // pretend the signal only became valid after the cues
  const [upper] = analyzeRecording(rec);
  assert.ok(upper?.usable);
  if (upper?.usable) assert.equal(upper.calibrated, false);
});

test("the safety gate is applied: cues during 'chest not visible' are not caught and nothing false is pressed", () => {
  const rec = fakeRecording();
  // from 45 s on the camera reports "chest not visible" (code 7) continuously, at 30 reports per second
  for (let t = 0; t < 80000; t += 33) rec.validations.push({ atMs: t, code: t >= 45000 ? 7 : 0 });
  const [upper] = analyzeRecording(rec, { gate: { warmupMs: 2000 } });
  assert.ok(upper?.usable);
  if (!upper?.usable) return;
  assert.ok(upper.calibrated, upper.calibration);
  assert.ok(upper.gateOpenFraction > 0.4 && upper.gateOpenFraction < 0.7, `open ${upper.gateOpenFraction}`);
  const late = upper.cues.filter((c) => c.cueMs >= 46000);
  assert.ok(late.length >= 2 && late.every((c) => !c.hit), "no press while the gate is closed");
  assert.deepEqual(upper.falsePresses, []);
});

test("mixed gesture cues are not treated as deep breath calibration", () => {
  const recording = fakeRecording();
  recording.cueLabels = recording.cues.map((_, i) => i < 3 ? "paced" : "slow-deep");
  const [upper] = analyzeRecording(recording);
  assert.equal(upper?.usable, false);
  assert.match(upper?.usable === false ? upper.reason : "", /mixed gesture protocol/);
});

test("gesture sweep: a bigger gesture gets a bigger ratio than a gesture that stays inside resting breathing", async () => {
  const { analyzeGestures } = await import("../scripts/spike-analysis.ts");
  const rec = fakeRecording({ cues: [20000, 30000, 40000, 50000, 60000, 70000] });
  rec.cueLabels = ["small", "small", "small", "big", "big", "big"];
  // make the second half's breaths much stronger by scaling the trace after 45 s around its median
  for (const x of rec.rec.upper) if ((x.tUs - Math.round(START * 1000)) / 1000 > 45000) x.value = x.value * 2.5;
  const out = analyzeGestures(rec, { warmupMs: 2000 });
  assert.ok(out, "enough data");
  const small = out?.gestures.find((g) => g.gesture === "small");
  const big = out?.gestures.find((g) => g.gesture === "big");
  assert.ok(small && big);
  assert.ok((big?.meanRatio ?? 0) > (small?.meanRatio ?? 99), `big ${big?.meanRatio} vs small ${small?.meanRatio}`);
  assert.equal(analyzeGestures({ ...rec, cueLabels: undefined }), null, "no labels: nothing to compare");
});

test("rhythm features: fast breathing has a higher fast-share, a held breath has almost no variability", async () => {
  const { rhythmFeatures } = await import("../scripts/spike-analysis.ts");
  const fs = 30;
  const make = (hz: number, amp: number) => Array.from({ length: 8 * fs }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / fs));
  const calm = rhythmFeatures(make(0.25, 0.6), fs);
  const fast = rhythmFeatures(make(0.9, 0.6), fs);
  const held = rhythmFeatures(make(0.25, 0.02), fs);
  assert.ok(fast.highRatio > 0.8 && calm.highRatio < 0.2, `fast ${fast.highRatio} calm ${calm.highRatio}`);
  assert.ok(Math.abs(fast.domHz - 0.9) < 0.06 && Math.abs(calm.domHz - 0.25) < 0.06);
  assert.ok(held.std < calm.std * 0.1);
});

test("rhythm analysis separates a burst of fast breathing from resting breathing in a recording", async () => {
  const { analyzeRhythm } = await import("../scripts/spike-analysis.ts");
  const fs = 30;
  const base = Math.round(START * 1000);
  const cues = [30000, 45000, 60000];
  const upper: Rec[] = [];
  for (let i = 0; i < fs * 75; i++) {
    const tMs = (i / fs) * 1000;
    const fast = cues.some((c) => tMs >= c && tMs < c + 7000);
    const v = fast ? 0.6 * Math.sin((2 * Math.PI * 0.9 * i) / fs) : 0.6 * Math.sin((2 * Math.PI * 0.25 * i) / fs) + 0.05 * Math.sin(i);
    upper.push({ tUs: base + Math.round(tMs * 1000), value: v, arrivalMs: START + Math.round(tMs) + 40 });
  }
  const rec: Recording = { version: 2, startedAtMs: START, readyAtMs: 2000, cues, cueLabels: ["pant", "pant", "pant"], rec: { upper, lower: [] }, validations: [] };
  const out = analyzeRhythm(rec, { warmupMs: 0 });
  assert.ok(out);
  const pant = out?.gestures.find((g) => g.gesture === "pant");
  assert.equal(pant?.clearFast, 3, JSON.stringify(pant));
  assert.equal(pant?.clearStill, 0);
});


test("panel captures preserve the preview gate decisions and cue clock", () => {
  const recording = fakeRecording();
  const first = recording.rec.upper[0];
  const second = recording.rec.upper[1];
  assert.ok(first && second);
  first.captureMs = 100;
  first.gateOpen = true;
  second.captureMs = 135;
  second.gateOpen = false;
  recording.validations = [{ atMs: 0, code: 7 }];
  const replay = replayChannel(recording, "upper");
  assert.equal(replay.wall(first), 100);
  assert.equal(replay.wall(second), 135);
  assert.deepEqual(replay.open.slice(0, 3), [true, false, false]);
});
