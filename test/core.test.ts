import { test } from "node:test";
import assert from "node:assert/strict";
import { Scanner, type ScanRow } from "../src/core/scanner.ts";
import { buildRows } from "../src/core/layout.ts";
import { Composer } from "../src/core/composer.ts";
import { Engine } from "../src/core/engine.ts";
import { Predictor } from "../src/core/predictor.ts";
import { SafetyGate, reasonFromValidationCode } from "../src/core/gate.ts";
import { TimingCalibrator } from "../research/respiration/calibration.ts";

function scanner(dwellMs = 1000) {
  const s = new Scanner({ dwellMs, firstItemExtraMs: 0 });
  s.setRows(buildRows([]), 0);
  s.start(0);
  return s;
}

test("scanner advances rows on the dwell clock and wraps", () => {
  const s = scanner();
  assert.equal(s.position.row, 0);
  s.tick(999);
  assert.equal(s.position.row, 0);
  s.tick(1000);
  assert.equal(s.position.row, 1);
  for (let t = 2000; t <= 5000; t += 1000) s.tick(t);
  assert.equal(s.position.row, 0, "wrapped after 5 rows");
});

test("selecting a row enters it; selecting an item returns that action and restarts at row level", () => {
  const s = scanner();
  assert.equal(s.select(100).kind, "enter");
  assert.equal(s.position.level, "item");
  s.tick(1100); // item 1 -> 'T'
  const a = s.select(1200);
  assert.deepEqual(a, { kind: "char", ch: "t" });
  assert.equal(s.position.level, "row");
  assert.equal(s.position.row, 0);
});

test("a press is resolved against the highlight from `atMs`, not the current one", () => {
  const s = scanner();
  s.select(10); // enter row 0 (E T A O I N S ↩)
  s.tick(1010); // item 1
  s.tick(2010); // item 2
  s.tick(3010); // item 3 (now)
  const a = s.select(3100, 1500); // person reacted while item 1 was lit
  assert.deepEqual(a, { kind: "char", ch: "t" });
});

test("scanning sleeps after idle loops and a press wakes it without typing", () => {
  const s = scanner();
  for (let t = 1000; t <= 15_000; t += 1000) s.tick(t);
  assert.equal(s.position.asleep, true);
  assert.deepEqual(s.select(16_000), { kind: "wake" });
  assert.equal(s.position.asleep, false);
});

test("items fall back to row level after the configured loops", () => {
  const s = scanner();
  s.select(0);
  const n = s.rows[0]!.items.length;
  for (let i = 1; i <= n * 2; i++) s.tick(i * 1000);
  assert.equal(s.position.level, "row");
});

test("paused or replaced highlights cannot produce delayed selections", () => {
  const scanner = new Scanner({ dwellMs: 100, firstItemExtraMs: 0 });
  const row: ScanRow = {
    id: "letters",
    label: "Letters",
    items: [{ id: "a", label: "A", action: { kind: "char", ch: "a" } }],
  };
  scanner.setRows([row], 0);
  scanner.start(0);
  assert.equal(scanner.select(10).kind, "enter");
  scanner.setPaused(true, 20);
  assert.equal(scanner.select(40, 15).kind, "back");
  scanner.setPaused(false, 50);
  assert.equal(scanner.select(60, 15).kind, "back");
  scanner.setRows([{ ...row, items: [{ id: "b", label: "B", action: { kind: "char", ch: "b" } }] }], 80);
  assert.equal(scanner.select(100, 65).kind, "back");
  assert.deepEqual(scanner.select(110, 90), { kind: "char", ch: "b" });
});

test("paused scanner does not move and resumes with a fresh dwell", () => {
  const s = scanner();
  s.setPaused(true, 0);
  s.tick(10_000);
  assert.equal(s.position.row, 0);
  s.setPaused(false, 10_000);
  s.tick(10_500);
  assert.equal(s.position.row, 0);
  s.tick(11_000);
  assert.equal(s.position.row, 1);
});

test("composer: capitalises sentences, handles punctuation, backspace, words, speak", () => {
  const c = new Composer(new Predictor());
  for (const ch of "hi") c.apply({ kind: "char", ch });
  assert.equal(c.text, "Hi");
  c.apply({ kind: "space" });
  c.apply({ kind: "space" });
  assert.equal(c.text, "Hi ");
  for (const ch of "wa") c.apply({ kind: "char", ch });
  c.apply({ kind: "word", word: "water" });
  assert.equal(c.text, "Hi water ");
  c.apply({ kind: "char", ch: "." });
  assert.equal(c.text, "Hi water. ");
  c.apply({ kind: "char", ch: "n" });
  assert.equal(c.text, "Hi water. N");
  c.apply({ kind: "backspace" });
  c.apply({ kind: "backspace" });
  assert.equal(c.text, "Hi water.");
  const fx = c.apply({ kind: "speak" });
  assert.deepEqual(fx, [{ type: "speak", text: "Hi water." }]);
  assert.deepEqual(c.apply({ kind: "clear" }), [{ type: "changed" }]);
  assert.deepEqual(c.apply({ kind: "speak" }), []);
});

test("predictor: phrases when empty, completions by prefix, learns what is used", () => {
  const p = new Predictor(["water", "wash", "walk", "want", "the"], ["I need water"]);
  assert.deepEqual(p.suggest(""), [{ kind: "phrase", text: "I need water" }]);
  assert.deepEqual(p.suggest("wa").map((s) => s.text), ["water", "wash", "walk", "want"]);
  p.learn("want");
  p.learn("want");
  assert.equal(p.suggest("wa")[0]?.text, "want");
  assert.deepEqual(p.suggest("zzz"), []);
  assert.ok(p.suggest("water ").length > 0, "next-word suggestions after a space");
});

test("safety gate: closed until warmed up, closes on bad camera state or stale samples", () => {
  const g = new SafetyGate({ staleAfterMs: 1000, warmupMs: 2000 });
  assert.equal(g.reason(0), "warming-up");
  g.onSample(0);
  assert.equal(g.reason(1000), "warming-up");
  g.onSample(2500);
  assert.equal(g.reason(2600), "ok");
  g.onValidation(5);
  assert.equal(g.reason(2700), "too-dark");
  g.onValidation(0);
  g.onSample(2800);
  assert.equal(g.reason(2900), "ok");
  assert.equal(g.reason(4500), "no-signal");
  assert.equal(reasonFromValidationCode(999), "no-signal", "unknown codes fail closed");
});

test("timing calibration measures the median and rejects inconsistent users", () => {
  const t = new TimingCalibrator();
  for (const [cue, fire] of [[0, 2000], [10_000, 12_200], [20_000, 21_900]] as const) {
    t.cue(cue);
    assert.ok(t.fire(fire) !== null);
  }
  const r = t.result();
  assert.ok(r.ok);
  assert.equal(r.latencyMs, 2000);

  const bad = new TimingCalibrator();
  for (const [cue, fire] of [[0, 500], [10_000, 15_500], [20_000, 20_600]] as const) {
    bad.cue(cue);
    bad.fire(fire);
  }
  assert.equal(bad.result().ok, false);
  assert.equal(new TimingCalibrator().fire(1), null);
});

test("eye holds keep the original target through slow recognition and cancel at a boundary", () => {
  const s = scanner(1000);
  s.setRows([{
    id: "keys", label: "Keys", items: [
      { id: "m", label: "M", action: { kind: "char", ch: "m" } },
      { id: "speak", label: "Oku", action: { kind: "speak" } },
      { id: "delete", label: "Sil", action: { kind: "backspace" } },
    ],
  }], 0);
  s.start(0, "item");
  s.tick(1000);
  assert.equal(s.holdAt(1060, 970, 1020), false);
  assert.equal(s.holdAt(1100, 880, 990), true);
  s.tick(2200);
  assert.equal(s.position.item, 0);
  assert.deepEqual(s.select(2250), { kind: "char", ch: "m" });

  s.tick(3250);
  assert.equal(s.holdAt(3300, 3255, 3280), true);
  s.tick(4250);
  assert.equal(s.position.item, 1);
  assert.deepEqual(s.select(4250), { kind: "speak" });
});

test("composer: after a message was read aloud, the next letter starts a new one", () => {
  const c = new Composer(new Predictor());
  for (const ch of "hi") c.apply({ kind: "char", ch });
  c.apply({ kind: "speak" });
  // Asking for speech is not enough: until it was really heard, the draft stays open.
  c.apply({ kind: "char", ch: "s" });
  assert.equal(c.text, "His");
  c.markSpoken("Hi");
  assert.equal(c.spoken, false);

  c.markSpoken("His");
  assert.equal(c.text, "His");
  assert.deepEqual(c.apply({ kind: "speak" }), [{ type: "speak", text: "His" }]);
  assert.equal(c.spoken, true);
  c.apply({ kind: "char", ch: "n" });
  assert.equal(c.text, "N");
  assert.equal(c.spoken, false);

  c.markSpoken("N");
  c.apply({ kind: "word", word: "water" });
  assert.equal(c.text, "Water ");
  c.markSpoken("Water");
  c.apply({ kind: "space" });
  assert.equal(c.text, "");
});

test("composer: deleting or punctuating edits the message that was read aloud", () => {
  const c = new Composer(new Predictor());
  c.apply({ kind: "word", word: "water" });
  c.markSpoken("Water");
  c.apply({ kind: "backspace" });
  assert.equal(c.text, "Water");
  c.apply({ kind: "char", ch: "s" });
  assert.equal(c.text, "Waters");
  c.markSpoken("Waters");
  c.apply({ kind: "char", ch: "?" });
  c.apply({ kind: "char", ch: "y" });
  assert.equal(c.text, "Waters? Y");
});

test("engine: a finished message stays visible and the suggestions start over", () => {
  const e = new Engine();
  const start = e.view(0).scan.rows[0]?.items.map((i) => i.label);
  e.finishMessage("nothing written", 0);
  assert.equal(e.view(0).spoken, false);
  assert.deepEqual(e.view(0).scan.rows[0]?.items.map((i) => i.label), start);
});
