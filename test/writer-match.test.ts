import assert from "node:assert/strict";
import { test } from "node:test";
import { matchWriter, WriterConflict, type WriterCandidate } from "../src/core/writer-match.ts";

function face(x: number, offset: number): WriterCandidate {
  return {
    rect: { x, y: 120, width: 120, height: 150 },
    descriptor: Float32Array.from({ length: 128 }, (_, i) => i === 0 ? offset : 0),
  };
}

const writer = face(200, 0).descriptor;

test("the selected face is kept when a separate person appears beside it", () => {
  const match = matchWriter(writer, [face(400, 0.63), face(200, 0.25)], 900, 600);
  assert.equal(match.state, "matched");
  if (match.state === "matched") assert.deepEqual(match.crop, face(200, 0).rect);
});

test("a person in the writer's old position cannot substitute for the selected face", () => {
  const position = face(200, 0).rect;
  assert.deepEqual(matchWriter(writer, [face(200, 0.63)], 900, 600, position), { state: "other" });
  assert.deepEqual(matchWriter(writer, [face(200, 0.51)], 900, 600, position), { state: "missing" });
  assert.deepEqual(matchWriter(writer, [face(405, 0.63)], 900, 600, position), { state: "missing" });
  assert.deepEqual(matchWriter(writer, [], 900, 600, position), { state: "missing" });
});

test("similar or overlapping candidate faces do not reach the input stream", () => {
  assert.deepEqual(matchWriter(writer, [face(200, 0.4), face(430, 0.47)], 900, 600), { state: "ambiguous" });
  assert.deepEqual(matchWriter(writer, [face(200, 0.23), face(315, 0.72)], 900, 600), { state: "ambiguous" });
});

test("a cropped face cannot make the stream sample outside of the original picture", () => {
  const match = matchWriter(writer, [face(785, 0.25)], 900, 600);
  assert.equal(match.state, "matched");
  if (match.state === "matched") assert.equal(match.crop.x + match.crop.width, 900);
});

test("a visitor moving into just the old camera padding does not interrupt the writer", () => {
  const target = face(200, 0.25);
  for (const x of [400, 355, 331, 320, 338]) {
    assert.deepEqual(matchWriter(writer, [target, face(x, 0.68)], 900, 600), {
      state: "matched", crop: target.rect,
    });
  }
});

test("only sustained fresh evidence of another face requests a handoff confirmation", () => {
  const conflict = new WriterConflict();
  assert.equal(conflict.isConfirmed("other", 0), false);
  assert.equal(conflict.isConfirmed("other", 250), false);
  assert.equal(conflict.isConfirmed("matched", 350), false);
  assert.equal(conflict.isConfirmed("other", 650), false);
  assert.equal(conflict.isConfirmed("other", 950), false);
  assert.equal(conflict.isConfirmed("other", 1250), false);
  assert.equal(conflict.isConfirmed("other", 1550), true);
  assert.equal(conflict.isConfirmed("other", 2200), false, "stale evidence starts over");
  assert.equal(conflict.isConfirmed("ambiguous", 2400), false);
  assert.equal(conflict.isConfirmed("ambiguous", 2700), false);
  assert.equal(conflict.isConfirmed("ambiguous", 3000), true);
});
