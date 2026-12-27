import { test } from "node:test";
import assert from "node:assert/strict";
import { BreathSwitch } from "../research/respiration/breath-switch.ts";
import { Calibrator } from "../research/respiration/calibration.ts";
import { SyntheticBreath, type SyntheticOptions } from "../research/respiration/synthetic.ts";
import type { TraceSample } from "../research/respiration/types.ts";

/** Calibrate on a synthetic session exactly as the app would. */
function calibrate(opts: Partial<SyntheticOptions> = {}) {
  const gen = new SyntheticBreath({ seed: 77, ...opts });
  const cal = new Calibrator();
  cal.begin("rest");
  for (let i = 0; i < gen.opts.fs * 16; i++) {
    const s = gen.next();
    cal.push(s.tUs, s.value);
  }
  const restFail = cal.endRest();
  assert.equal(restFail, null);
  cal.begin("deep");
  const t0 = gen.timeS;
  for (const at of [t0 + 1, t0 + 7, t0 + 13]) gen.injectDeepBreath(at);
  for (let i = 0; i < gen.opts.fs * 20; i++) {
    const s = gen.next();
    cal.push(s.tUs, s.value);
  }
  return cal.finish();
}

function run(sw: BreathSwitch, samples: readonly TraceSample[]) {
  const fires: number[] = [];
  for (const s of samples) {
    const ev = sw.push(s.tUs, s.value);
    if (ev) fires.push(s.tUs / 1e6);
  }
  return fires;
}

test("calibration finds polarity and a threshold between rest and deep peaks", () => {
  const up = calibrate({ polarity: 1 });
  assert.ok(up.ok);
  assert.equal(up.polarity, 1);
  assert.ok(up.threshold > up.restPeak && up.threshold < up.deepPeak);
  assert.ok(up.separation > 2);

  const down = calibrate({ polarity: -1 });
  assert.ok(down.ok);
  assert.equal(down.polarity, -1);
});

test("calibration refuses when deep breaths are not distinguishable", () => {
  const r = calibrate({ deepAmp: 0.4 });
  assert.equal(r.ok, false);
});

test("each deliberate breath fires exactly once, and resting breathing never fires", () => {
  const cal = calibrate();
  assert.ok(cal.ok);
  const sw = new BreathSwitch(Calibrator.toConfig(cal));
  const deepAt = [10, 22, 35, 50, 64, 80, 95];
  const fires = run(sw, SyntheticBreath.run(110, deepAt, { seed: 5 }));
  assert.equal(fires.length, deepAt.length, `fires at ${fires.map((f) => f.toFixed(1)).join(",")}`);
  fires.forEach((f, i) => {
    const at = deepAt[i] as number;
    assert.ok(f > at + 0.4 && f < at + 2.6, `fire ${f} vs breath ${at}`);
  });
});

test("ten minutes of resting breathing with noise and drift: zero false presses", () => {
  const cal = calibrate();
  assert.ok(cal.ok);
  for (const seed of [11, 12, 13]) {
    const sw = new BreathSwitch(Calibrator.toConfig(cal));
    const fires = run(sw, SyntheticBreath.run(600, [], { seed, noiseSd: 0.12, driftAmp: 0.8 }));
    assert.equal(fires.length, 0, `seed ${seed}`);
  }
});

test("works at low sample rates and for an inverted trace", () => {
  for (const fs of [8, 30]) {
    for (const polarity of [1, -1] as const) {
      const cal = calibrate({ fs, polarity });
      assert.ok(cal.ok, `fs ${fs}`);
      const sw = new BreathSwitch(Calibrator.toConfig(cal));
      const fires = run(sw, SyntheticBreath.run(60, [12, 30, 48], { fs, polarity, seed: 9 }));
      assert.equal(fires.length, 3, `fs ${fs} polarity ${polarity}`);
    }
  }
});

test("a closed gate can never press and re-settles on reopening", () => {
  const cal = calibrate();
  assert.ok(cal.ok);
  const sw = new BreathSwitch(Calibrator.toConfig(cal));
  const samples = SyntheticBreath.run(70, [10, 30, 55], { seed: 3 });
  const fires: number[] = [];
  for (const s of samples) {
    const t = s.tUs / 1e6;
    sw.setGate(!(t >= 25 && t < 45)); // gate closed over the second deep breath
    const ev = sw.push(s.tUs, s.value);
    if (ev) fires.push(t);
  }
  assert.equal(fires.length, 2);
  assert.ok(fires.every((f) => f < 25 || f > 45));
});

test("a long sample gap re-seeds instead of firing", () => {
  const cal = calibrate();
  assert.ok(cal.ok);
  const sw = new BreathSwitch(Calibrator.toConfig(cal));
  const a = SyntheticBreath.run(20, [], { seed: 4 });
  const fires = run(sw, a);
  // Jump the trace by a large step after a 5 s gap: a level shift must not look like a breath.
  const shifted = SyntheticBreath.run(20, [], { seed: 4, offset: 135 }).map((s) => ({ tUs: s.tUs + 25e6, value: s.value }));
  fires.push(...run(sw, shifted));
  assert.equal(fires.length, 0);
});

test("non-monotonic and non-finite samples are ignored", () => {
  const sw = new BreathSwitch({ threshold: 1 });
  assert.equal(sw.push(1_000_000, 1), null);
  assert.equal(sw.push(900_000, 50), null);
  assert.equal(sw.push(Number.NaN, 1), null);
  assert.equal(sw.push(2_000_000, Number.POSITIVE_INFINITY), null);
});
