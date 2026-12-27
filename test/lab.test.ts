import { test } from "node:test";
import assert from "node:assert/strict";
import { EyeLab, EYE_LAB_CUES } from "../src/core/eye-lab.ts";

const advance = (lab: EyeLab, start: number, end: number, closed: (time: number) => boolean, valid = true) => {
  for (let t = start; t < end; t += 50) {
    lab.tick(t);
    lab.push(t, closed(t), valid);
  }
};

test("guided test recognizes six deliberate closures and ignores normal blinks", () => {
  const lab = new EyeLab(0, 900);
  let t = 0;
  while (lab.phase !== "done" && t < 65_000) {
    lab.tick(t);
    const cue = lab.cues.at(-1);
    const sinceCue = t - (cue?.atMs ?? 0);
    const closed = lab.phase === "cue" ? sinceCue >= 650 && sinceCue < 1800 : t % 1000 < 150;
    lab.push(t, closed, true);
    t += 50;
  }
  assert.equal(lab.report.completed, true);
  assert.equal(lab.report.hits, EYE_LAB_CUES);
  assert.equal(lab.report.measurable, EYE_LAB_CUES);
  assert.equal(lab.report.quietPresses, 0);
  assert.equal(lab.report.extraPresses, 0);
  assert.equal(lab.report.medianLatencyMs, 1550);
});

test("unusable signal never produces a selection or a measurable cue", () => {
  const lab = new EyeLab(0, 900);
  advance(lab, 0, 5000, () => false);
  advance(lab, 5000, 9000, () => true, false);
  lab.tick(9000);
  assert.equal(lab.report.hits, 0);
  assert.equal(lab.report.measurable, 0);
});

test("a partial closure cannot survive a camera interruption", () => {
  const lab = new EyeLab(0, 900);
  advance(lab, 0, 5000, () => false);
  advance(lab, 5000, 6000, (t) => t >= 5500);
  lab.interrupt();
  advance(lab, 6000, 9000, () => true);
  assert.equal(lab.cues[0]?.presses.length, 0);
});

test("unintended quiet-period selections are reported separately", () => {
  const lab = new EyeLab(0, 900);
  advance(lab, 0, 5000, (t) => t >= 1000 && t < 2500);
  assert.equal(lab.report.quietPresses, 1);
  assert.equal(lab.report.hits, 0);
});
