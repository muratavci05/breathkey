import { test } from "node:test";
import assert from "node:assert/strict";
import { ScreenLight, parseLightMode } from "../src/core/screen-light.ts";

test("manual modes ignore the camera", () => {
  const off = new ScreenLight("off");
  const soft = new ScreenLight("soft");
  const bright = new ScreenLight("bright");
  for (const r of ["ok", "too-dark", "motion"] as const) {
    assert.equal(off.update(r, 0), "off");
    assert.equal(soft.update(r, 0), "soft");
    assert.equal(bright.update(r, 0), "bright");
  }
});

test("auto stays off in a well lit room", () => {
  const l = new ScreenLight("auto");
  for (let t = 0; t < 60_000; t += 100) assert.equal(l.update("ok", t), "off");
});

test("auto switches on after a sustained 'too dark' and steps up if the room stays dark", () => {
  const l = new ScreenLight("auto");
  assert.equal(l.update("too-dark", 0), "off");
  assert.equal(l.update("too-dark", ScreenLight.DARK_AFTER_MS - 1), "off");
  assert.equal(l.update("too-dark", ScreenLight.DARK_AFTER_MS), "soft");
  const litAt = ScreenLight.DARK_AFTER_MS;
  assert.equal(l.update("too-dark", litAt + ScreenLight.STEP_UP_AFTER_MS - 1), "soft");
  assert.equal(l.update("too-dark", litAt + ScreenLight.STEP_UP_AFTER_MS), "bright");
});

test("a brief dark moment does not switch the light on", () => {
  const l = new ScreenLight("auto");
  l.update("too-dark", 0);
  l.update("too-dark", 1000);
  assert.equal(l.update("ok", 1100), "off");
  // the timer restarted: another 1.4 s of darkness is still not enough
  assert.equal(l.update("too-dark", 2000), "off");
  assert.equal(l.update("too-dark", 3400), "off");
  assert.equal(l.update("too-dark", 3500), "soft");
});

test("auto never switches itself off again (no flicker loop), and stays soft once the camera is happy", () => {
  const l = new ScreenLight("auto");
  l.update("too-dark", 0);
  assert.equal(l.update("too-dark", 2000), "soft");
  for (let t = 2100; t < 120_000; t += 100) assert.equal(l.update("ok", t), "soft");
});

test("changing the mode resets what auto learned", () => {
  const l = new ScreenLight("auto");
  l.update("too-dark", 0);
  assert.equal(l.update("too-dark", 2000), "soft");
  l.setMode("auto");
  assert.equal(l.update("ok", 2100), "off");
});

test("unknown stored values fall back to auto", () => {
  assert.equal(parseLightMode("bright"), "bright");
  assert.equal(parseLightMode("disco"), "auto");
  assert.equal(parseLightMode(undefined), "auto");
});
