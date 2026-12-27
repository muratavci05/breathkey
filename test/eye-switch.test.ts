import { test } from "node:test";
import assert from "node:assert/strict";
import { EyeSwitch, parseEyeHold } from "../src/core/eye-switch.ts";
import { Engine } from "../src/core/engine.ts";
import type { Effect } from "../src/core/composer.ts";
import type { LanguageCode } from "../src/core/language.ts";
import { PACKS } from "../src/lang/index.ts";

const FRAME = 33;

/** Feed per-frame eye states: open until `from`, closed for `closedMs`, then open. */
function feed(sw: EyeSwitch, t0: number, t1: number, closedAt: (t: number) => boolean) {
  const presses: number[] = [];
  for (let t = t0; t < t1; t += FRAME) {
    const p = sw.push(t, closedAt(t));
    if (p) presses.push(p.onsetMs);
  }
  return presses;
}

test("natural blinks (up to 400 ms) never press", () => {
  const sw = new EyeSwitch();
  const blinks = [1000, 2500, 2900, 4000, 6000]; // includes a quick double blink
  const presses = feed(sw, 0, 8000, (t) => blinks.some((b) => t >= b && t < b + 400));
  assert.deepEqual(presses, []);
});

test("a deliberate closure presses once, while the eyes are still closed", () => {
  const sw = new EyeSwitch({ holdMs: 900 });
  const presses: Array<{ onsetMs: number; atMs: number }> = [];
  for (let t = 0; t < 6000; t += FRAME) {
    const p = sw.push(t, t >= 1000 && t < 4000); // eyes shut for 3 s
    if (p) presses.push(p);
  }
  assert.equal(presses.length, 1);
  const [p] = presses;
  assert.ok(p && p.onsetMs >= 1000 && p.onsetMs < 1000 + FRAME);
  assert.ok(p && p.atMs >= 1900 && p.atMs < 1900 + 2 * FRAME, `fired at ${p?.atMs}`);
});

test("two closures with open eyes between them press twice; flicker does not re-arm", () => {
  const sw = new EyeSwitch({ holdMs: 900, rearmMs: 300 });
  const closed = (t: number) => (t >= 500 && t < 1600) || (t >= 1640 && t < 1700) || (t >= 2500 && t < 3600);
  assert.equal(feed(sw, 0, 5000, closed).length, 2);
});

test("eyes closed from the start do not press until they have been seen open", () => {
  const sw = new EyeSwitch();
  assert.deepEqual(feed(sw, 0, 3000, () => true), []);
});

test("a short signal gap keeps a closure alive, but its time does not count", () => {
  const sw = new EyeSwitch({ holdMs: 900, maxGapMs: 400, graceMs: 1000 });
  feed(sw, 0, 600, () => false);
  assert.equal(sw.push(600, true), null);
  assert.equal(sw.push(900, true), null); // 300 ms seen
  assert.equal(sw.push(1500, true), null); // 600 ms unseen
  assert.equal(sw.push(1800, true), null); // 600 ms seen
  const press = sw.push(2100, true); // 900 ms seen
  assert.equal(press?.onsetMs, 600);
});

test("a long signal gap requires another open-to-closed transition", () => {
  const sw = new EyeSwitch({ holdMs: 900, maxGapMs: 400, graceMs: 1000 });
  feed(sw, 0, 600, () => false);
  assert.equal(sw.push(600, true), null);
  assert.equal(sw.push(1800, true), null);
  assert.deepEqual(feed(sw, 1830, 3000, () => true), []);
  feed(sw, 3000, 3390, () => false);
  assert.deepEqual(feed(sw, 3390, 4600, () => true), [3390]);
});

test("a slow, irregular camera signal still recognizes held eyes and never turns blinks into presses", () => {
  // As logged on a busy computer: about five samples a second, with pauses of up to 0.7 s.
  const gaps = [90, 210, 140, 480, 120, 260, 700, 110, 190, 330, 520, 100];
  for (let shift = 0; shift < gaps.length; shift++) {
    const run = (closedAt: (t: number) => boolean) => {
      const sw = new EyeSwitch();
      let presses = 0;
      for (let t = 0, i = shift; t < 30_000; t += gaps[i++ % gaps.length] as number) if (sw.push(t, closedAt(t))) presses++;
      return presses;
    };
    assert.equal(run((t) => t % 6000 >= 3000 && t % 6000 < 5600), 5, `held eyes, shift ${shift}`);
    assert.equal(run((t) => t % 2500 < 350), 0, `blinks, shift ${shift}`);
  }
});

test("progress builds up to 1 and resets when the eyes open", () => {
  const sw = new EyeSwitch({ holdMs: 1000 });
  feed(sw, 0, 500, () => false);
  for (let t = 500; t <= 1000; t += 50) sw.push(t, true);
  assert.ok(Math.abs(sw.progress - 0.5) < 1e-9, String(sw.progress));
  sw.push(1050, false);
  assert.equal(sw.progress, 0);
  assert.equal(parseEyeHold("long"), "long");
  assert.equal(parseEyeHold("x"), "standard");
});

/** A person who closes their eyes for a second when their target lights up. */
function typeWithEyes(target: string, language: LanguageCode, opts: { reactMs?: number; dwellMs?: number; next?: string } = {}) {
  const pack = PACKS[language];
  const engine = new Engine({ language: pack, scanner: { dwellMs: opts.dwellMs ?? 1800 } });
  const spoken: string[] = [];
  engine.subscribe((e: Effect) => {
    if (e.type !== "speak") return;
    spoken.push(e.text);
    // Playback succeeded: go on with the next message.
    if (opts.next && spoken.length === 1) {
      goal = opts.next.toLocaleLowerCase(pack.locale);
      engine.finishMessage(e.text, now);
    }
  });
  let goal = target.toLocaleLowerCase(pack.locale);
  const reactMs = opts.reactMs ?? 600;
  let closeAt = -1;
  let lastKey = "";
  let calibrated = false;
  let now = 0;
  for (; now < 600_000 && spoken.length < (opts.next ? 2 : 1); now += FRAME) {
    engine.setValidation(0, now);
    if (!calibrated && engine.signalReason(now) === "ok") {
      engine.applyEyeCheck(now);
      calibrated = true;
    }
    const closed = closeAt >= 0 && now >= closeAt && now < closeAt + 1200;
    if (closeAt >= 0 && now >= closeAt + 1200) closeAt = -1;
    engine.pushEyes(closed, now);
    engine.tick(now);
    const v = engine.view(now);
    if (!v.gate.open || closeAt >= 0) continue;
    const text = v.spoken ? "" : v.text.toLocaleLowerCase(pack.locale);
    const want = text.length < goal.length ? goal[text.length] : "SPEAK";
    const sc = v.scan;
    const key = `${sc.asleep}-${sc.level}-${sc.row}-${sc.item}-${text}`;
    if (key === lastKey) continue;
    lastKey = key;
    const row = sc.rows[sc.row];
    const match = (it?: { kind: string; label: string }) =>
      !!it && (want === "SPEAK" ? it.kind === "speak" : it.kind === "char" && it.label.toLocaleLowerCase(pack.locale) === want);
    const hit = sc.asleep || (sc.level === "row" ? !!row?.items.some(match) : match(row?.items[sc.item]));
    if (hit) closeAt = now + reactMs;
  }
  return { spoken, text: engine.view(now).text, seconds: now / 1000 };
}

test("end to end: a word is written and spoken with the eyes alone, in three languages", () => {
  for (const [language, word] of [["en", "ice"], ["de", "grüße"], ["tr", "ışık"]] as const) {
    const r = typeWithEyes(word, language);
    const pack = PACKS[language];
    const expected = word[0]?.toLocaleUpperCase(pack.locale) + word.slice(1);
    assert.deepEqual(r.spoken, [expected], `${language}: ${r.text}`);
  }
});

test("end to end: the second message is read without the first one", () => {
  assert.deepEqual(typeWithEyes("susadım", "tr", { next: "üşüdüm" }).spoken, ["Susadım", "Üşüdüm"]);
});

test("closing the eyes late in a highlight still selects that highlight", () => {
  // The person reacts 1.5 s into a 1.8 s highlight and holds through its old deadline.
  const r = typeWithEyes("tea", "en", { reactMs: 1500 });
  assert.deepEqual(r.spoken, ["Tea"]);
});

test("eye input does not close the gate when only the chest is unreadable, and a lost face cancels a closure", () => {
  const engine = new Engine({ gate: { warmupMs: 0 } });
  engine.applyEyeCheck(0);
  let t = 0;
  for (; t < 2000; t += FRAME) {
    engine.setValidation(7, t); // chest not visible
    engine.pushEyes(false, t);
  }
  assert.equal(engine.view(t).gate.open, true);
  // eyes close, then the face is lost half-way: no press
  for (; t < 2600; t += FRAME) {
    engine.setValidation(0, t);
    engine.pushEyes(true, t);
  }
  engine.setValidation(1, t);
  engine.pushEyes(true, t);
  for (t += FRAME; t < 3400; t += FRAME) {
    engine.setValidation(0, t);
    engine.pushEyes(true, t);
  }
  assert.equal(engine.view(t).lastPress, null);
});

test("Baba and the final M are written and read repeatedly at different points in each highlight", () => {
  for (const word of ["baba", "babam"]) {
    for (const reactMs of [170, 310, 840, 1350, 1600]) {
      const result = typeWithEyes(word, "tr", { reactMs });
      const expected = word[0]!.toUpperCase() + word.slice(1);
      assert.equal(result.text, expected, `draft at ${reactMs} ms`);
      assert.deepEqual(result.spoken, [expected], `speech at ${reactMs} ms`);
    }
  }
});

test("speech pauses scanning and held eyes cannot select when playback finishes", () => {
  const engine = new Engine({ gate: { warmupMs: 0 }, scanner: { dwellMs: 10000 } });
  engine.applyEyeCheck(0);
  const frame = (time: number, closed: boolean) => {
    engine.setValidation(0, time);
    engine.pushEyes(closed, time);
    engine.tick(time);
  };
  for (let t = 0; t <= 1000; t += 50) frame(t, false);
  assert.equal(engine.view(1000).gate.open, true);
  const position = engine.view(1000).scan;
  engine.setSpeaking(true, 1000);
  for (let t = 1050; t <= 13000; t += 50) frame(t, true);
  assert.equal(engine.view(13000).gate.reason, "speaking");
  assert.deepEqual(engine.view(13000).scan, position);
  assert.equal(engine.view(13000).lastPress, null);

  engine.setSpeaking(false, 13000);
  for (let t = 13050; t <= 14500; t += 50) frame(t, true);
  assert.equal(engine.view(14500).lastPress, null);
  for (let t = 14550; t <= 15000; t += 50) frame(t, false);
  for (let t = 15050; t <= 16100; t += 50) frame(t, true);
  assert.ok(engine.view(16100).lastPress);
});
