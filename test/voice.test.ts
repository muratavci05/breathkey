import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSayVoices, pickVoice, voiceBaseName } from "../src/core/voice.ts";

// Real `say -v ?` lines, including localized names and novelty voices.
const SAY_OUTPUT = [
  "Bad News            en_US    # Hello! My name is Bad News.",
  "Daniel              en_GB    # Hello! My name is Daniel.",
  "Samantha            en_US    # Hello! My name is Samantha.",
  "Zarvox              en_US    # Hello! My name is Zarvox.",
  "Anna (Almanca (Almanya)) de_DE    # Hallo! Ich heiße Anna.",
  "Eddy (Almanca (Almanya)) de_DE    # Hallo! Ich heiße Eddy.",
  "Eddy (İngilizce (ABD)) en_US    # Hello! My name is Eddy.",
  "Yelda (Türkçe (Türkiye)) tr_TR    # Merhaba, benim adım Yelda.",
  "",
].join("\n");

test("parses `say -v ?` including long localized names", () => {
  const v = parseSayVoices(SAY_OUTPUT);
  assert.equal(v.length, 8);
  assert.deepEqual(v[0], { name: "Bad News", locale: "en-US" });
  assert.deepEqual(v[4], { name: "Anna (Almanca (Almanya))", locale: "de-DE" });
  assert.equal(voiceBaseName("Eddy (Almanca (Almanya))"), "Eddy");
});

test("picks a voice of the wanted gender in the wanted language", () => {
  const v = parseSayVoices(SAY_OUTPUT);
  assert.equal(voiceBaseName(pickVoice(v, "en", "female").voice?.name ?? ""), "Samantha");
  assert.equal(voiceBaseName(pickVoice(v, "en", "male").voice?.name ?? ""), "Daniel");
  assert.equal(voiceBaseName(pickVoice(v, "de", "female").voice?.name ?? ""), "Anna");
  // The German male voice must be the German "Eddy", not the English one with the same name.
  const de = pickVoice(v, "de", "male");
  assert.equal(de.voice?.locale, "de-DE");
  assert.equal(voiceBaseName(de.voice?.name ?? ""), "Eddy");
  assert.equal(de.exact, true);
});

test("the selected gender never plays the other voice", () => {
  const v = parseSayVoices(SAY_OUTPUT);
  assert.deepEqual(pickVoice(v, "tr", "male"), { voice: null, exact: false });
  assert.equal(voiceBaseName(pickVoice(v, "tr", "female").voice?.name ?? ""), "Yelda");
  assert.deepEqual(pickVoice([{ name: "Daniel", locale: "en" }], "en", "female"), { voice: null, exact: false });
});

test("novelty voices are never chosen and an empty list yields no voice", () => {
  const novelty = parseSayVoices("Zarvox              en_US    # x\nBells               en_US    # x\n");
  assert.equal(pickVoice(novelty, "en", "male").voice, null);
  assert.equal(pickVoice([], "de", "female").voice, null);
});
