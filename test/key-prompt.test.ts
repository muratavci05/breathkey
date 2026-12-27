import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeKey } from "../scripts/key-prompt.ts";

test("a key is one unbroken run of printable characters", () => {
  assert.ok(looksLikeKey("AbCdEf0123456789_-AbCdEf0123456789"));
});

test("pasted log lines, sentences, empty text and line breaks are not accepted as a key", () => {
  assert.ok(!looksLikeKey(""));
  assert.ok(!looksLikeKey("short"));
  assert.ok(!looksLikeKey("W20261212 12:33:55.692752 23216936 avfoundation_camera_source.mm:1374] AVFoundation: device does not support"));
  assert.ok(!looksLikeKey("two words here that are long enough"));
  assert.ok(!looksLikeKey("line1abcdefghijklmnop\nline2abcdefghijklmnop"));
  assert.ok(!looksLikeKey("x".repeat(500)));
});
