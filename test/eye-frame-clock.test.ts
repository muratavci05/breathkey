import { test } from "node:test";
import assert from "node:assert/strict";
import { EyeFrameClock } from "../src/core/eye-frame-clock.ts";

test("repeated SDK frames keep the original camera timestamp and cover timestamp uncertainty", () => {
  const clock = new EyeFrameClock();
  for (const t of [1000, 1033, 1066]) clock.sent(t, 10);
  for (const t of [1099, 1132, 1165]) clock.sent(t, 98);
  clock.sent(1198, 177);
  const a = clock.forMetric(1100_000);
  const b = clock.forMetric(1135_000);
  assert.equal(a?.sampleMs, 98);
  assert.equal(b?.sampleMs, 98);
  assert.equal(a?.earliestMs, -30);
  assert.equal(b?.latestMs, 98);
  clock.sent(1231, null);
  assert.equal(clock.forMetric(1235_000), null);
  assert.equal(clock.forMetric(1500_000), null);
});

test("a result stamped slightly ahead of the clock belongs to the newest picture", () => {
  const clock = new EyeFrameClock();
  for (let t = 1000; t <= 1330; t += 33) clock.sent(t, t - 5);
  assert.equal(clock.forMetric(1400_000)?.sampleMs, 1325);
  assert.equal(clock.forMetric(1470_000)?.latestMs, 1325);
  assert.equal(clock.forMetric(1490_000), null);
});
