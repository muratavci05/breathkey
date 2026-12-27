import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, saveConfig } from "../src/main/config.ts";

test("settings recover from invalid JSON and valid JSON with an invalid shape", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "breathkey-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");

  for (const data of ["{", "null", "[]", '{"learned":null,"speed":"invalid","showPreview":-1}']) {
    writeFileSync(file, data);
    const config = loadConfig(file, {});
    assert.equal(config.speed, "standard");
    assert.equal(config.showPreview, true);
    assert.equal(config.cameraResolution, "1080p");
    assert.deepEqual(config.learned, {});
  }
  assert.equal("input" in loadConfig(file, {}), false);
  saveConfig(file, { speed: "quick", showPreview: false, language: "tr", input: "breath", eyeHold: "long" });
  assert.equal("input" in loadConfig(file, {}), false);
  assert.equal(loadConfig(file, {}).eyeHold, "long");
  saveConfig(file, { input: "nose", eyeHold: 5 });
  assert.equal("input" in loadConfig(file, {}), false);
  assert.equal(loadConfig(file, {}).eyeHold, "long");
  assert.doesNotMatch(readFileSync(file, "utf8"), /"input"/);
  assert.equal(loadConfig(file, {}).speed, "quick");
  assert.equal(loadConfig(file, {}).showPreview, false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("environment options stay out of saved settings and legacy words survive updates", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "breathkey-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ apiKey: "file-key", learnedWords: { hello: 5 } }));

  const env = { BREATHKEY_SOURCE: "sim", BREATHKEY_API_KEY: "runtime-key" };
  assert.equal(loadConfig(file, env).apiKey, "runtime-key");
  assert.equal(loadConfig(file, env).source, "sim");
  saveConfig(file, { language: "de", source: "sim", cameraResolution: "720p" });
  saveConfig(file, { voiceGender: "male", language: null, cameraResolution: "4K" });
  const result = loadConfig(file, {});
  assert.equal(result.language, "de");
  assert.equal(result.voiceGender, "male");
  assert.equal(result.cameraResolution, "720p");
  assert.equal(result.apiKey, "file-key");
  assert.equal(result.source, "sdk");
  assert.deepEqual(result.learned, { en: { hello: 5 } });
  assert.doesNotMatch(readFileSync(file, "utf8"), /runtime-key|"source"|learnedWords/);
});

test("the caregiver's language is saved apart from the writer's language", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "breathkey-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ language: "tr" }));
  assert.equal(loadConfig(file, {}).partnerLanguage, "auto");

  saveConfig(file, { partnerLanguage: "de" });
  saveConfig(file, { language: "en", partnerLanguage: "invalid" });
  assert.equal(loadConfig(file, {}).language, "en");
  assert.equal(loadConfig(file, {}).partnerLanguage, "de");

  saveConfig(file, { partnerLanguage: "auto" });
  assert.equal(loadConfig(file, {}).partnerLanguage, "auto");
});

test("the screen language is stored apart from the writer's and the caregiver's language", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "breathkey-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ language: "tr", partnerLanguage: "de" }));
  assert.equal(loadConfig(file, {}).interfaceLanguage, "auto");

  saveConfig(file, { interfaceLanguage: "en" });
  saveConfig(file, { interfaceLanguage: "invalid" });
  const { language, partnerLanguage, interfaceLanguage } = loadConfig(file, {});
  assert.deepEqual([language, partnerLanguage, interfaceLanguage], ["tr", "de", "en"]);
});
