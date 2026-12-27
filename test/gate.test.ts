import { test } from "node:test";
import assert from "node:assert/strict";
import { SafetyGate } from "../src/core/gate.ts";
import { SDK_GATE } from "../research/respiration/gate.ts";

/** Feed a gate the way the app does: a sample and a validation report every 33 ms. */
function run(codeAt: (tMs: number) => number, ms: number, opts = {}) {
  const g = new SafetyGate(opts);
  let closures = 0;
  let wasOpen = false;
  let openMs = 0;
  for (let t = 0; t <= ms; t += 33) {
    g.onSample(t);
    g.onValidation(codeAt(t), t);
    const open = g.isOpen(t);
    if (wasOpen && !open) closures++;
    if (open) openMs += 33;
    wasOpen = open;
  }
  return { g, closures, openFraction: openMs / ms };
}

test("a short flicker of a soft state (chest not visible) does not close the gate", () => {
  const { g, closures } = run((t) => (t >= 5000 && t < 5300 ? 7 : 0), 8000);
  assert.equal(closures, 0);
  assert.equal(g.isOpen(8000), true);
});

test("a soft state that lasts closes the gate, and reopening needs a steady OK", () => {
  const { g } = run((t) => (t >= 5000 && t < 7000 ? 7 : 0), 7000);
  assert.equal(g.reason(7000), "chest-not-visible", "closed after 600 ms of it");
  // 300 ms of OK is not enough, a new bad report restarts the wait
  g.onSample(7033);
  g.onValidation(0, 7033);
  g.onValidation(0, 7300);
  assert.equal(g.isOpen(7300), false);
  g.onValidation(7, 7333);
  g.onValidation(0, 7400);
  g.onValidation(0, 7800);
  assert.equal(g.isOpen(7800), false, "the interruption restarted the 500 ms wait");
  g.onSample(7900);
  g.onValidation(0, 7900);
  g.onSample(7950);
  g.onValidation(0, 7950);
  assert.equal(g.isOpen(7950), true);
});

test("hard states close the gate at once, flicker tolerance or not", () => {
  for (const code of [1, 2, 12, 5, 6, 999]) {
    const { g } = run((t) => (t >= 5000 && t < 5033 ? code : 0), 5033);
    assert.equal(g.isOpen(5033), false, `code ${code}`);
  }
});

test("without a clock the gate is strict: any non-OK report closes it, OK reopens it at once", () => {
  const g = new SafetyGate({ warmupMs: 0 });
  g.onSample(0);
  g.onValidation(0);
  assert.equal(g.isOpen(100), true);
  g.onValidation(7);
  assert.equal(g.isOpen(100), false);
  g.onValidation(0);
  assert.equal(g.isOpen(100), true);
});

test("stale samples still close a clocked gate", () => {
  const g = new SafetyGate();
  for (let t = 0; t <= 3000; t += 33) {
    g.onSample(t);
    g.onValidation(0, t);
  }
  assert.equal(g.isOpen(3000), true);
  assert.equal(g.reason(3000 + 2000), "no-signal");
});

test("with the flicker seen in real recordings the gate stays usable instead of closing dozens of times", () => {
  // real SDK pattern: short valid runs between short bad runs (medians ~0.1 s), here for 30 s, then a steady OK
  const flicker = (t: number) => (t < 30000 ? ((Math.floor(t / 100) % 2 === 0) ? 0 : 7) : 0);
  const clocked = run(flicker, 40000);
  const strict = new SafetyGate({ warmupMs: 0 });
  let strictClosures = 0;
  let was = false;
  for (let t = 0; t <= 40000; t += 33) {
    strict.onSample(t);
    strict.onValidation(flicker(t));
    const o = strict.isOpen(t);
    if (was && !o) strictClosures++;
    was = o;
  }
  assert.ok(strictClosures > 100, `strict gate closes constantly (${strictClosures})`);
  assert.ok(clocked.closures <= 1, `clocked gate closes at most once (${clocked.closures})`);
  assert.equal(clocked.g.isOpen(40000), true);
});

test("the real SDK's start-up swing is ignored: the gate stays closed for SDK_SETTLE_MS after the first sample", async () => {
  const { SDK_SETTLE_MS } = await import("../research/respiration/gate.ts");
  const gate = new SafetyGate({ warmupMs: SDK_SETTLE_MS });
  let t = 0;
  for (; t < SDK_SETTLE_MS - 500; t += 33) { gate.onValidation(0, t); gate.onSample(t); }
  assert.equal(gate.reason(t), "warming-up");
  for (; t < SDK_SETTLE_MS + 600; t += 33) { gate.onValidation(0, t); gate.onSample(t); }
  assert.equal(gate.isOpen(t), true);
  assert.equal(SDK_SETTLE_MS, 12_000);
});

test("after a motion disturbance the gate stays closed while the SDK re-settles, even though the camera says OK", () => {
  const { g } = run((t) => (t >= 5000 && t < 5200 ? 12 : 0), 5200, { disturbanceHoldMs: 12000 });
  assert.equal(g.isOpen(5200), false);
  // 8 s later the camera has said OK all along, but the trace is still decaying
  for (let t = 5233; t <= 13000; t += 33) {
    g.onSample(t);
    g.onValidation(0, t);
  }
  assert.equal(g.isOpen(13000), false);
  assert.equal(g.reason(13000), "warming-up", "the person is told the signal is getting ready");
  for (let t = 13033; t <= 17500; t += 33) {
    g.onSample(t);
    g.onValidation(0, t);
  }
  assert.equal(g.isOpen(17500), true, "open again 12 s after the last disturbance report");
});

test("a persistent face-position problem also holds the gate, a brief flicker of it does not", () => {
  const brief = run((t) => (t >= 5000 && t < 5300 ? 15 : 0), 9000, { disturbanceHoldMs: 12000 });
  assert.equal(brief.closures, 0, "tolerated flicker: no closure, no hold");
  const long = run((t) => (t >= 5000 && t < 6500 ? 15 : 0), 9000, { disturbanceHoldMs: 12000 });
  assert.equal(long.g.isOpen(9000), false, "closed by a lasting problem, then held while the SDK settles");
});

test("chest-not-visible closures are not held: that report does not disturb the SDK's trace", () => {
  const { g } = run((t) => (t >= 5000 && t < 7000 ? 7 : 0), 8000, { disturbanceHoldMs: 12000 });
  assert.equal(g.isOpen(8000), true);
});


test("the SDK gate needs explicit camera validation before opening", () => {
  const gate = new SafetyGate({ ...SDK_GATE, warmupMs: 0 });
  gate.onSample(0);
  assert.equal(gate.isOpen(0), false);
  gate.onValidation(7, 0);
  assert.equal(gate.isOpen(0), false);
  gate.onValidation(0, 100);
  assert.equal(gate.isOpen(100), true);
});

test("fresh trace does not keep the SDK gate open when validation goes stale", () => {
  const gate = new SafetyGate({ ...SDK_GATE, warmupMs: 0 });
  gate.onValidation(0, 0);
  gate.onSample(0);
  assert.equal(gate.isOpen(0), true);
  gate.onSample(1600);
  assert.equal(gate.reason(1600), "no-signal");
  gate.onValidation(0, 1600);
  assert.equal(gate.isOpen(1600), false);
  gate.onValidation(0, 2100);
  assert.equal(gate.isOpen(2100), true);
});

test("a single lasting face-position report also starts the disturbance hold", () => {
  const gate = new SafetyGate({ warmupMs: 0, disturbanceHoldMs: 12000 });
  gate.onValidation(0, 0);
  gate.onSample(0);
  gate.onValidation(3, 100);
  assert.equal(gate.reason(700), "face-position");
  gate.onValidation(0, 800);
  gate.onValidation(0, 1300);
  gate.onSample(1300);
  assert.equal(gate.reason(1300), "warming-up");
});
