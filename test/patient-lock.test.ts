import { test } from "node:test";
import assert from "node:assert/strict";
import { PatientLock } from "../src/core/patient-lock.ts";
import { Engine } from "../src/core/engine.ts";
import type { FaceBox } from "../src/core/types.ts";
import { tr } from "../src/lang/tr.ts";

const FRAME = 33;
const PATIENT = { cx: 640, cy: 330, w: 250, h: 310 };
const VISITOR = { cx: 1010, cy: 300, w: 320, h: 400 };

function box(tMs: number, who: typeof PATIENT, reset = false, dx = 0): FaceBox {
  return { tUs: tMs * 1000, cx: who.cx + dx, cy: who.cy, w: who.w, h: who.h, reset };
}

function learned(): PatientLock {
  const lock = new PatientLock();
  for (let t = 0; t < 3000; t += FRAME) lock.learn(box(t, PATIENT, false, Math.sin(t / 300) * 10));
  assert.deepEqual(lock.lock(), { ok: true });
  return lock;
}

test("a different position pauses input and a returning face needs explicit confirmation", () => {
  const lock = learned();
  let t = 3000;
  for (; t < 4000; t += FRAME) lock.push(box(t, PATIENT, false, 30)); // small head movement
  assert.equal(lock.state(t * 1000), "patient");
  lock.push(box(t, VISITOR, true));
  assert.equal(lock.state(t * 1000), "someone-else");
  for (t += FRAME; t < 6000; t += FRAME) lock.push(box(t, VISITOR));
  assert.equal(lock.state(t * 1000), "someone-else");
  // the SDK goes back to the patient: a moment of checking first
  lock.push(box(t, PATIENT, true));
  assert.equal(lock.state(t * 1000), "checking");
  for (t += FRAME; t < 6600; t += FRAME) lock.push(box(t, PATIENT));
  assert.equal(lock.state(t * 1000), "rejoin");
  assert.equal(lock.confirmRejoin(t * 1000), true);
  assert.equal(lock.state(t * 1000), "patient");
  // no face box for a while
  assert.equal(lock.state((t + 2000) * 1000), "no-face");
});

test("a face much closer or further away is not the patient", () => {
  const lock = learned();
  lock.push({ ...box(3100, PATIENT), w: PATIENT.w * 1.6 });
  assert.equal(lock.state(3100_000), "someone-else");
  lock.push({ ...box(3200, PATIENT), w: PATIENT.w * 0.6 });
  assert.equal(lock.state(3200_000), "someone-else");
});

test("learning refuses when two people took turns in view, and a face switch restarts it", () => {
  const lock = new PatientLock();
  for (let t = 0; t < 3000; t += FRAME) lock.learn(box(t, (t / FRAME) % 3 < 1 ? VISITOR : PATIENT));
  assert.deepEqual(lock.lock(), { ok: false, reason: "inconsistent" });
  assert.equal(lock.locked, false);

  const again = new PatientLock();
  for (let t = 0; t < 2000; t += FRAME) again.learn(box(t, VISITOR));
  // the visitor stepped away and the SDK switched to the patient: only the patient is learned
  for (let t = 2000; t < 3000; t += FRAME) again.learn(box(t, PATIENT, t === 2000));
  assert.deepEqual(again.lock(), { ok: true });
  again.push(box(3000, PATIENT));
  assert.equal(again.state(3000_000), "patient");
  assert.deepEqual(new PatientLock().lock(), { ok: false, reason: "no-faces" });
});

test("the lock slowly follows the patient's drift, but not a jump", () => {
  const lock = learned();
  let t = 3000;
  // over ten minutes the patient sinks lower in the bed by more than a face width
  for (let i = 0; t < 603_000; t += FRAME, i++) lock.push({ ...box(t, PATIENT), cy: PATIENT.cy + (300 * (t - 3000)) / 600_000 });
  assert.equal(lock.state(t * 1000), "patient");
  // a jump of the same size is someone else
  lock.push(box(t, PATIENT));
  assert.equal(lock.state(t * 1000), "someone-else");
});

test("an identical box after a short gap or a tracking reset cannot resume automatically", () => {
  for (const [gap, reset] of [[33, true], [2000, false]] as const) {
    const lock = learned();
    lock.push(box(3000, PATIENT));
    let t = 3000 + gap;
    lock.push(box(t, PATIENT, reset));
    assert.equal(lock.state(t * 1000), "checking");
    assert.equal(lock.confirmRejoin(t * 1000), false);
    for (const end = t + 800; t < end; t += FRAME) lock.push(box(t, PATIENT));
    assert.equal(lock.state(t * 1000), "rejoin");
    assert.equal(lock.confirmRejoin((t + 800) * 1000), false, "stale boxes cannot be confirmed");
    assert.equal(lock.confirmRejoin(t * 1000), true);
    assert.equal(lock.state(t * 1000), "patient");
  }
});

/** Drive an eye-input engine with the patient set up; returns helpers for the rest of the scene. */
function eyeScene(faces = true, verifiedWriter = false) {
  const engine = new Engine({ verifiedWriter, gate: { warmupMs: 0 } });
  let t = 0;
  const frame = (who: typeof PATIENT | null, closed: boolean, code = 0, reset = false) => {
    engine.setValidation(code, t);
    if (faces && who) engine.pushFace(box(t, who, reset), t);
    engine.pushEyes(closed, t);
    engine.tick(t);
    t += FRAME;
  };
  engine.beginPatientLock();
  if (verifiedWriter) engine.setWriterMatch("matched", t);
  for (let i = 0; i < 90; i++) frame(PATIENT, false);
  const lock = engine.applyEyeCheck(t);
  for (let i = 0; i < 20; i++) frame(PATIENT, false);
  return { engine, frame, lock, now: () => t };
}

test("another face can be in view while the original track stays continuous", () => {
  const { engine, frame, lock, now } = eyeScene();
  assert.deepEqual(lock, { ok: true });
  for (let i = 0; i < 40; i++) frame(PATIENT, false, 2);
  for (let i = 0; i < 40; i++) frame(PATIENT, true, 2);
  assert.equal(engine.view(now()).resumePending, false);
  assert.notEqual(engine.view(now()).lastPress, null);
});

test("a handoff freezes the draft and eye presses until someone explicitly resumes the single-face session", () => {
  const { engine, frame, now } = eyeScene();
  const n = (count: number, who = PATIENT, closed = false, code = 0) => {
    for (let i = 0; i < count; i++) frame(who, closed, code);
  };
  const spoken: string[] = [];
  engine.subscribe((effect) => { if (effect.type === "speak") spoken.push(effect.text); });
  n(36, PATIENT, true); n(15); n(36, PATIENT, true); n(15);
  const draft = engine.view(now()).text;
  const press = engine.view(now()).lastPress;
  assert.ok(draft);
  assert.deepEqual(spoken, [draft]);

  frame(VISITOR, false, 2, true);
  n(50, VISITOR, true, 2);
  assert.equal(engine.view(now()).gate.reason, "not-patient");
  assert.equal(engine.resumePatient(now()), false);
  frame(PATIENT, false, 2, true);
  n(24, PATIENT, false, 2);
  assert.equal(engine.view(now()).gate.reason, "confirm-patient");
  assert.equal(engine.resumePatient(now()), false, "a second face is still reported");

  // A different person at the same position can never resume using the eye switch.
  for (let i = 0; i < 3; i++) { n(36, PATIENT, true); n(15); }
  assert.equal(engine.view(now()).canResume, true);
  assert.equal(engine.view(now()).lastPress, press);
  assert.equal(engine.view(now()).text, draft);
  assert.deepEqual(spoken, [draft]);

  assert.equal(engine.resumePatient(now()), true);
  assert.equal(engine.view(now()).resumePending, false);
  n(36, PATIENT, true);
  assert.equal(engine.view(now()).lastPress, press, "must see open eyes after resuming");
  n(15); n(36, PATIENT, true);
  assert.notEqual(engine.view(now()).lastPress, press);
});

test("a planned pause blocks eye input immediately and requires a separate resume action", () => {
  const { engine, frame, now } = eyeScene();
  engine.pausePatient(now());
  for (let i = 0; i < 45; i++) frame(PATIENT, true);
  assert.equal(engine.view(now()).lastPress, null);
  assert.equal(engine.view(now()).canResume, true);
  assert.equal(engine.resumePatient(now()), true);
  assert.equal(engine.view(now()).gate.open, true);
});

test("required face tracking cannot start with no reference samples", () => {
  const engine = new Engine({ requirePatientLock: true });
  assert.deepEqual(engine.applyEyeCheck(1000), { ok: false, reason: "no-faces" });
  assert.equal(engine.view(1000).calibrated, false);
});

test("eye input keeps working while the camera says the face is too high, too low, too close, too far or not straight on", () => {
  const { engine, frame, now } = eyeScene();
  for (const code of [15, 16, 13, 14, 3, 7, 17]) {
    for (let i = 0; i < 40; i++) frame(PATIENT, false, code);
    assert.equal(engine.view(now()).gate.open, true, `code ${code}`);
  }
  for (let i = 0; i < 40; i++) frame(PATIENT, true, 15);
  assert.notEqual(engine.view(now()).lastPress, null);
});

test("without face landmarks the keyboard runs unlocked and any second face pauses it", () => {
  const { engine, frame, lock, now } = eyeScene(false);
  assert.deepEqual(lock, { ok: false, reason: "no-faces" });
  assert.equal(engine.view(now()).patient, "off");
  assert.equal(engine.view(now()).gate.open, true);
  for (let i = 0; i < 10; i++) frame(null, false, 2);
  assert.equal(engine.view(now()).gate.open, false);
});

test("setup does not start while the faces seen disagree", () => {
  const engine = new Engine({ gate: { warmupMs: 0 } });
  engine.beginPatientLock();
  for (let t = 0; t < 3000; t += FRAME) {
    engine.setValidation(0, t);
    engine.pushFace(box(t, (t / FRAME) % 3 < 1 ? VISITOR : PATIENT), t);
    engine.pushEyes(false, t);
  }
  assert.deepEqual(engine.applyEyeCheck(3000), { ok: false, reason: "inconsistent" });
  assert.equal(engine.view(3000).calibrated, false);
});

test("one eye selection gives the partner a translated answer and preserves the writer's draft", () => {
  const { engine, frame, now } = eyeScene();
  engine.setLanguage(tr, now());
  const run = (count: number, who = PATIENT, closed = false) => {
    for (let i = 0; i < count; i++) frame(who, closed);
  };
  run(12);
  run(36, PATIENT, true); run(15);
  run(36, PATIENT, true); run(15);
  const draft = engine.view(now()).text;
  assert.ok(draft);

  const utterances: unknown[] = [];
  engine.subscribe((effect) => { if (effect.type === "speak") utterances.push(effect); });
  assert.equal(engine.askQuestion("pillow", "de", now()), true);
  assert.equal(engine.askQuestion("break", "en", now()), false);
  assert.equal(engine.view(now()).scan.level, "item");
  assert.equal(engine.view(now()).scan.rows[0]?.items[0]?.label, "Biraz yükseltin, lütfen.");
  assert.deepEqual(utterances, []);

  frame(VISITOR, false, 0, true);
  run(50, VISITOR, true);
  assert.equal(engine.view(now()).conversation?.reply, null);
  assert.deepEqual(utterances, []);

  frame(PATIENT, false, 0, true);
  run(30);
  assert.equal(engine.resumePatient(now()), true);
  run(16);
  run(36, PATIENT, true);
  assert.equal(engine.view(now()).conversation?.reply, 0);
  assert.equal(engine.view(now()).text, draft);
  assert.equal(engine.view(now()).scan.level, "row");
  assert.deepEqual(utterances, [{ type: "speak", lang: "de", text: "Etwas höher, bitte." }]);
});

test("dismissing a question by eye returns to the keyboard without speaking", () => {
  const { engine, frame, now } = eyeScene();
  const spoken: string[] = [];
  engine.subscribe((effect) => { if (effect.type === "speak") spoken.push(effect.text); });
  assert.equal(engine.askQuestion("window", "de", now()), true);
  for (let i = 0; i < 245 && engine.view(now()).scan.item !== 3; i++) frame(PATIENT, false);
  assert.equal(engine.view(now()).scan.item, 3);
  for (let i = 0; i < 9; i++) frame(PATIENT, false);
  for (let i = 0; i < 36; i++) frame(PATIENT, true);
  assert.equal(engine.view(now()).conversation, null);
  assert.equal(engine.view(now()).scan.level, "row");
  assert.deepEqual(spoken, []);
});

test("a long absence without a handoff resumes only after the verified writer opens their eyes", () => {
  const { engine, frame, lock, now } = eyeScene(true, true);
  assert.deepEqual(lock, { ok: true });
  const n = (count: number, who = PATIENT, closed = false) => {
    for (let i = 0; i < count; i++) frame(who, closed);
  };
  n(36, PATIENT, true); n(15);
  n(36, PATIENT, true); n(15);
  const draft = engine.view(now()).text;
  const press = engine.view(now()).lastPress;
  assert.ok(draft);

  engine.setWriterMatch("missing", now());
  n(85, VISITOR, true);
  assert.equal(engine.view(now()).gate.open, false);
  assert.equal(engine.view(now()).lastPress, press);
  assert.equal(engine.resumePatient(now()), false);

  engine.setWriterMatch("matched", now());
  frame(PATIENT, true, 0, true);
  n(40, PATIENT, true);
  assert.equal(engine.view(now()).gate.reason, "open-eyes-to-resume");
  assert.equal(engine.view(now()).resumePending, false);
  assert.equal(engine.view(now()).lastPress, press);
  assert.equal(engine.view(now()).text, draft);

  n(15); n(36, PATIENT, true);
  assert.notEqual(engine.view(now()).lastPress, press);
});

for (const conflict of ["other", "ambiguous"] as const) {
  test(`a confirmed ${conflict} face requires operator confirmation and open eyes`, () => {
    const { engine, frame, now } = eyeScene(true, true);
    engine.setWriterMatch(conflict, now());
    assert.equal(engine.view(now()).resumePending, true);
    engine.setWriterMatch("missing", now());
    assert.equal(engine.resumePatient(now()), false);

    engine.setWriterMatch("matched", now());
    for (let i = 0; i < 36; i++) frame(PATIENT, false);
    assert.equal(engine.view(now()).canResume, true);
    assert.equal(engine.view(now()).gate.open, false);
    assert.equal(engine.resumePatient(now()), true);
    assert.equal(engine.view(now()).gate.reason, "open-eyes-to-resume");
    frame(PATIENT, false);
    assert.equal(engine.view(now()).gate.open, true);

    engine.pausePatient(now());
    assert.equal(engine.view(now()).resumePending, true);
    assert.equal(engine.view(now()).gate.open, false);
    assert.equal(engine.resumePatient(now()), true);
    assert.equal(engine.view(now()).gate.reason, "open-eyes-to-resume");
  });
}

test("completed setup clears an earlier conflict for the reverified writer", () => {
  const engine = new Engine({ verifiedWriter: true, gate: { warmupMs: 0 } });
  engine.setWriterMatch("other", 0);
  engine.setWriterMatch("matched", 100);
  engine.setValidation(0, 620);
  assert.deepEqual(engine.applyEyeCheck(620), { ok: true });
  assert.equal(engine.view(620).resumePending, false);
  assert.equal(engine.view(620).gate.open, false);

  engine.pushEyes(false, 650);
  assert.equal(engine.view(650).gate.open, true);
});
