import { test } from "node:test";
import assert from "node:assert/strict";
import { EyeClosureDetector, MESH_POINTS, eyeAspectRatio, type MeshPoint } from "../src/core/eye-openness.ts";
import { EyeSwitch } from "../src/core/eye-switch.ts";

/**
 * A face mesh with only the eye points placed (MediaPipe order). Each eye is 50 px wide, the outer
 * corners 160 px apart; `gap` is the distance between the lids, so the eye aspect ratio is gap / 50.
 */
function mesh(gap: number, gapLeft = gap): MeshPoint[] {
  const pts: MeshPoint[] = Array.from({ length: 478 }, () => ({ x: 640, y: 360 }));
  const eye = (corner: number, upper: [number, number], inner: number, lower: [number, number], x0: number, g: number) => {
    pts[corner] = { x: x0, y: 300 };
    pts[inner] = { x: x0 + 50, y: 300 };
    pts[upper[0]] = { x: x0 + 17, y: 300 - g / 2 };
    pts[upper[1]] = { x: x0 + 33, y: 300 - g / 2 };
    pts[lower[0]] = { x: x0 + 17, y: 300 + g / 2 };
    pts[lower[1]] = { x: x0 + 33, y: 300 + g / 2 };
  };
  // right eye: 33 outer corner, 160/158 upper lid, 133 inner corner, 144/153 lower lid
  eye(33, [160, 158], 133, [144, 153], 560, gap);
  // left eye: 362 inner corner, 385/387 upper lid, 263 outer corner, 380/373 lower lid
  eye(362, [385, 387], 263, [380, 373], 670, gapLeft);
  return pts;
}

test("the eye aspect ratio is the lid gap over the eye width, from both eyes", () => {
  assert.ok(Math.abs((eyeAspectRatio(mesh(15)) ?? 0) - 0.3) < 1e-9);
  assert.ok(Math.abs((eyeAspectRatio(mesh(3)) ?? 0) - 0.06) < 1e-9);
  assert.ok(Math.abs((eyeAspectRatio(mesh(15, 5)) ?? 0) - 0.2) < 1e-9);
});

test("points that are not a face mesh give no eye ratio", () => {
  assert.equal(eyeAspectRatio(null), null);
  assert.equal(eyeAspectRatio(mesh(15).slice(0, MESH_POINTS - 1)), null);
  // every point in the same place: no eye shape
  assert.equal(eyeAspectRatio(Array.from({ length: MESH_POINTS }, () => ({ x: 1, y: 1 }))), null);
  // one eye missing: the other one still counts
  const oneEye = mesh(15);
  oneEye[160] = { x: null, y: null };
  assert.ok(Math.abs((eyeAspectRatio(oneEye) ?? 0) - 0.3) < 1e-9);
});

const FRAME = 33;

/** Feed `ms` of frames at a constant ratio (with a little landmark noise); returns the last verdict. */
function feed(det: EyeClosureDetector, from: number, ms: number, ear: number, out: Array<boolean | null> = []): number {
  let t = from;
  for (; t < from + ms; t += FRAME) out.push(det.push(t, ear + Math.sin(t / 97) * 0.008));
  return t;
}

test("the detector learns the open level first, then sees a held closure as closed for all of it", () => {
  const det = new EyeClosureDetector();
  const first: Array<boolean | null> = [];
  let t = feed(det, 0, 3000, 0.28, first);
  assert.equal(first[0], null, "no verdict before there is history");
  assert.equal(first.at(-1), false);
  const shut: Array<boolean | null> = [];
  t = feed(det, t, 2000, 0.07, shut);
  assert.ok(shut.every((c) => c === true), "closed for the whole 2 s");
  const open: Array<boolean | null> = [];
  feed(det, t, 500, 0.28, open);
  assert.equal(open.at(-1), false);
});

test("a natural blink is short and a held closure is a press", () => {
  const det = new EyeClosureDetector();
  const sw = new EyeSwitch({ holdMs: 900 });
  let presses = 0;
  const run = (from: number, ms: number, ear: number) => {
    let t = from;
    for (; t < from + ms; t += FRAME) {
      const c = det.push(t, ear);
      if (c !== null && sw.push(t, c)) presses++;
    }
    return t;
  };
  let t = run(0, 3000, 0.3);
  // ordinary blinks: about 150 ms shut, a few seconds apart
  for (let i = 0; i < 5; i++) {
    t = run(t, 150, 0.05);
    t = run(t, 3000, 0.3);
  }
  assert.equal(presses, 0);
  t = run(t, 2000, 0.05);
  t = run(t, 1000, 0.3);
  assert.equal(presses, 1);
});

test("a slow change of head pose or camera angle is not a closure", () => {
  const det = new EyeClosureDetector();
  let t = feed(det, 0, 3000, 0.3);
  // over 20 s the person looks further down at the screen: the eyes look narrower to the camera
  const seen: Array<boolean | null> = [];
  for (let i = 0; i < 600; i++, t += FRAME) seen.push(det.push(t, 0.3 - (0.1 * i) / 600));
  assert.ok(seen.every((c) => c === false));
});

test("no verdict when the eyes were never seen open, and none from unusable frames", () => {
  const det = new EyeClosureDetector();
  const out: Array<boolean | null> = [];
  feed(det, 0, 5000, 0.06, out);
  assert.ok(out.every((c) => c === null));
  const det2 = new EyeClosureDetector();
  const t = feed(det2, 0, 3000, 0.3);
  assert.equal(det2.push(t, null), null);
  assert.equal(det2.share, null);
});

test("after a reset the detector learns again before it judges", () => {
  const det = new EyeClosureDetector();
  const t = feed(det, 0, 3000, 0.3);
  det.reset();
  assert.equal(det.push(t + FRAME, 0.05), null);
  assert.equal(det.openLevel, null);
});
