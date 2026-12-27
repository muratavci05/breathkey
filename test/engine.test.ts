import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/core/engine.ts";

const openEngine = (gate: { validationStaleAfterMs?: number; staleAfterMs?: number } = {}) => {
  const engine = new Engine({ gate: { warmupMs: 0, ...gate } });
  engine.setValidation(0, 0);
  engine.pushEyes(false, 0);
  engine.applyEyeCheck(0);
  return engine;
};

test("eye samples cannot select before setup", () => {
  const engine = new Engine({ gate: { warmupMs: 0 } });
  for (let t = 0; t < 5000; t += 50) {
    engine.setValidation(0, t);
    engine.pushEyes(t > 1000 && t < 3000, t);
    engine.tick(t);
  }
  assert.equal(engine.view(5000).calibrated, false);
  assert.equal(engine.view(5000).text, "");
  assert.equal(engine.view(5000).lastPress, null);
});

test("motion pauses eye input and cancels any in-progress selection", () => {
  const engine = openEngine();
  for (let t = 50; t < 1400; t += 50) {
    engine.setValidation(t >= 1000 ? 12 : 0, t);
    engine.pushEyes(t >= 700, t);
    engine.tick(t);
  }
  assert.equal(engine.view(1400).gate.reason, "motion");
  assert.equal(engine.view(1400).lastPress, null);
});

test("interrupted unlocked face tracking requires a new setup", () => {
  const engine = openEngine();
  assert.equal(engine.view(0).gate.open, true);
  engine.interruptSubject(100);
  engine.setValidation(0, 700);
  engine.pushEyes(true, 700);
  assert.equal(engine.view(700).gate.reason, "subject-interrupted");
  assert.equal(engine.view(700).lastPress, null);
  engine.beginRecalibration(700);
  assert.equal(engine.view(700).calibrated, false);
  engine.applyEyeCheck(800);
  assert.equal(engine.view(800).gate.open, true);
});

test("an unobserved camera interval cannot silently resume an unlocked session", () => {
  const engine = openEngine({ validationStaleAfterMs: 100 });
  for (const t of [200, 400, 600, 800]) {
    engine.setValidation(0, t);
    engine.pushEyes(false, t);
  }
  assert.equal(engine.view(800).gate.reason, "subject-interrupted");
});

test("invalid and repeated eye timestamps cannot extend readiness", () => {
  const engine = openEngine({ staleAfterMs: 100 });
  engine.pushEyes(false, 1, 1);
  engine.pushEyes(false, 90, NaN);
  engine.pushEyes(false, 95, 1);
  assert.equal(engine.view(102).gate.reason, "no-signal");
});
