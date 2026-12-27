import { test } from "node:test";
import assert from "node:assert/strict";
import { BreathSwitch } from "../research/respiration/breath-switch.ts";
import { Calibrator } from "../research/respiration/calibration.ts";
import { SyntheticBreath, type SyntheticOptions } from "../research/respiration/synthetic.ts";

function calibrate(opts: Partial<SyntheticOptions>) {
  const gen = new SyntheticBreath(opts);
  const cal = new Calibrator();
  cal.begin("rest");
  for (let i = 0; i < gen.opts.fs * 16; i++) {
    const s = gen.next();
    cal.push(s.tUs, s.value);
  }
  cal.endRest();
  cal.begin("deep");
  const t0 = gen.timeS;
  for (const at of [t0 + 1, t0 + 7.5, t0 + 14]) gen.injectDeepBreath(at);
  for (let i = 0; i < gen.opts.fs * 21; i++) {
    const s = gen.next();
    cal.push(s.tUs, s.value);
  }
  return cal.finish();
}

interface Condition {
  name: string;
  harsh: boolean;
  opts: Partial<SyntheticOptions>;
}

const CONDITIONS: Condition[] = [];
for (const restPeriodS of [3.2, 4.5, 7]) {
  for (const fs of [8, 15, 30]) {
    for (const [driftAmp, noiseSd, harsh] of [
      [0.4, 0.06, false],
      [0.7, 0.12, false],
      [1.2, 0.2, true], // drift as large as the breathing itself
    ] as const) {
      CONDITIONS.push({
        name: `period ${restPeriodS}s, ${fs} Hz, drift ${driftAmp}, noise ${noiseSd}`,
        harsh,
        opts: { restPeriodS, fs, driftAmp, noiseSd },
      });
    }
  }
}

/**
 * Safety is absolute: in EVERY condition a resting person must never produce a press.
 * Sensitivity is required wherever the signal is usable; in harsh conditions the system
 * may refuse to calibrate (asking the person to retry) but must still never press falsely.
 */
test("robustness matrix: never a false press; deliberate breaths caught when the signal is usable", () => {
  const usable = { hits: 0, total: 0, calFail: 0 };
  const harsh = { hits: 0, total: 0, calFail: 0 };
  let falsePresses = 0;
  const problems: string[] = [];

  for (const c of CONDITIONS) {
    const bucket = c.harsh ? harsh : usable;
    for (const seed of [1, 2, 3]) {
      const cal = calibrate({ ...c.opts, seed: seed * 31 });
      if (!cal.ok) {
        bucket.calFail++;
        problems.push(`calibration refused: ${c.name} seed ${seed} (${cal.reason}, harsh=${c.harsh})`);
        continue;
      }
      let sw = new BreathSwitch(Calibrator.toConfig(cal));
      let fp = 0;
      for (const s of SyntheticBreath.run(180, [], { ...c.opts, seed: seed * 7 })) if (sw.push(s.tUs, s.value)) fp++;
      falsePresses += fp;
      if (fp > 0) problems.push(`false presses: ${fp} in ${c.name} seed ${seed}`);

      sw = new BreathSwitch(Calibrator.toConfig(cal));
      const at = [12, 28, 44, 60, 76, 92];
      const fires: number[] = [];
      for (const s of SyntheticBreath.run(110, at, { ...c.opts, seed: seed * 7 + 1 })) if (sw.push(s.tUs, s.value)) fires.push(s.tUs / 1e6);
      for (const a of at) {
        bucket.total++;
        if (fires.some((f) => f > a + 0.3 && f < a + 3.2)) bucket.hits++;
        else if (!c.harsh) problems.push(`missed breath at ${a}s: ${c.name} seed ${seed}`);
      }
      assert.ok(fires.length <= at.length, `${c.name}: ${fires.length} presses for ${at.length} breaths`);
    }
  }
  const msg = problems.join("\n");
  assert.equal(falsePresses, 0, msg);
  // Refusing to calibrate (and asking for another try) is safe but should be rare.
  assert.ok(usable.calFail <= 2, `calibration refused ${usable.calFail} times\n${msg}`);
  assert.ok(usable.hits / usable.total >= 0.99, `usable hit rate ${(usable.hits / usable.total).toFixed(3)}\n${msg}`);
  assert.ok(harsh.hits / Math.max(1, harsh.total) >= 0.75, `harsh hit rate ${(harsh.hits / Math.max(1, harsh.total)).toFixed(3)}`);
});
