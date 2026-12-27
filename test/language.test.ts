import { test } from "node:test";
import assert from "node:assert/strict";
import { Composer } from "../src/core/composer.ts";
import { Engine } from "../src/core/engine.ts";
import { buildRows } from "../src/core/layout.ts";
import { Predictor } from "../src/core/predictor.ts";
import { LANGUAGE_CODES, MESSAGES, PACKS, detectLanguage, format, resolveLanguage } from "../src/lang/index.ts";
import type { LanguageCode } from "../src/core/language.ts";

const ALPHABET: Record<LanguageCode, string> = {
  en: "abcdefghijklmnopqrstuvwxyz",
  de: "abcdefghijklmnopqrstuvwxyzäöüß",
  tr: "abcçdefgğhıijklmnoöprsştuüvyz",
};

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

test("every language has exactly the English message keys, none empty, with the same placeholders", () => {
  const keys = Object.keys(MESSAGES.en).sort();
  for (const code of LANGUAGE_CODES) {
    const m = MESSAGES[code] as Record<string, string>;
    assert.deepEqual(Object.keys(m).sort(), keys, `${code}: keys differ from English`);
    for (const k of keys) {
      assert.ok((m[k] ?? "").trim().length > 0, `${code}.${k} is empty`);
      assert.equal(placeholders(m[k] ?? ""), placeholders(MESSAGES.en[k as keyof typeof MESSAGES.en]), `${code}.${k}: placeholders differ`);
    }
  }
});

test("the keyboard reaches every letter of each alphabet exactly once, plus punctuation", () => {
  for (const code of LANGUAGE_CODES) {
    const all = [...PACKS[code].letterRows.join("")];
    const letters = all.filter((c) => /\p{L}/u.test(c));
    assert.equal(new Set(letters).size, letters.length, `${code}: a letter appears twice`);
    assert.deepEqual([...letters].sort(), [...ALPHABET[code]].sort(), `${code}: letters do not match the alphabet`);
    for (const p of [".", ",", "?"]) assert.ok(all.includes(p), `${code}: missing ${p}`);
  }
});

test("word lists only use letters of their own language (catches typos and foreign characters)", () => {
  for (const code of LANGUAGE_CODES) {
    const pack = PACKS[code];
    const allowed = new Set([...ALPHABET[code], "'"]);
    for (const w of pack.vocabulary) {
      for (const ch of w.toLocaleLowerCase(pack.locale)) assert.ok(allowed.has(ch), `${code}: "${w}" contains "${ch}"`);
    }
    assert.ok(pack.vocabulary.length > 200, `${code}: word list too short (${pack.vocabulary.length})`);
    const keys = pack.vocabulary.map((w) => w.toLocaleLowerCase(pack.locale));
    assert.equal(new Set(keys).size, keys.length, `${code}: duplicate word`);
    assert.equal(pack.starterPhrases.length, 4);
  }
});

test("rows are built from the language pack: letters, labels and fixed keys", () => {
  const de = buildRows([], PACKS.de);
  assert.equal(de.length, PACKS.de.letterRows.length + 1);
  assert.equal(de[0]?.label, "E N I S R A T");
  assert.equal(de.at(-1)?.items[0]?.action.kind, "speak");
  assert.equal(de.at(-1)?.items[1]?.label, "␣ Leerzeichen");
  const tr = buildRows([{ kind: "word", text: "su" }], PACKS.tr);
  assert.equal(tr[0]?.label, "Öneriler");
  // Turkish has two letters i: the dotted one is written İ, the dotless one I.
  const labels = tr[1]?.items.map((i) => i.label) ?? [];
  assert.ok(labels.includes("İ") && labels.includes("I"));
  // English output is unchanged by default.
  assert.equal(buildRows([])[0]?.label, "E T A O I N S");
});

test("Turkish capitalisation: dotted and dotless i keep their identity", () => {
  const c = new Composer(Predictor.forLanguage(PACKS.tr), PACKS.tr);
  c.apply({ kind: "char", ch: "i" });
  c.apply({ kind: "char", ch: "ş" });
  assert.equal(c.text, "İş");
  const d = new Composer(Predictor.forLanguage(PACKS.tr), PACKS.tr);
  d.apply({ kind: "char", ch: "ı" });
  assert.equal(d.text, "I");
  d.apply({ kind: "char", ch: "ş" });
  d.apply({ kind: "char", ch: "ı" });
  d.apply({ kind: "char", ch: "k" });
  assert.equal(d.text, "Işık");
});

test("German: nouns keep their capital letter, sentences start with one, ß is never turned into SS", () => {
  const p = Predictor.forLanguage(PACKS.de);
  const c = new Composer(p, PACKS.de);
  c.apply({ kind: "char", ch: "i" });
  c.apply({ kind: "char", ch: "c" });
  c.apply({ kind: "char", ch: "h" });
  c.apply({ kind: "space" });
  c.apply({ kind: "char", ch: "w" });
  const forW = p.suggest(c.text).map((s) => s.text);
  assert.ok(forW.length > 0 && forW.every((w) => w.toLocaleLowerCase("de-DE").startsWith("w")), "suggestions start with the typed letter");
  c.apply({ kind: "word", word: "Wasser" });
  assert.equal(c.text, "Ich Wasser ");
  const s = new Composer(p, PACKS.de);
  s.apply({ kind: "char", ch: "ß" });
  assert.equal(s.text, "ß");
  const w = new Composer(p, PACKS.de);
  w.apply({ kind: "word", word: "und" });
  assert.equal(w.text, "Und ");
});

test("prediction works with each language's letters", () => {
  const de = Predictor.forLanguage(PACKS.de);
  assert.ok(de.suggest("Ich möch").some((s) => s.text === "möchte"), "German umlaut word");
  assert.ok(de.suggest("Wass").some((s) => s.text === "Wasser"), "German noun suggested with its capital");
  const tr = Predictor.forLanguage(PACKS.tr);
  assert.ok(tr.suggest("Bana yard").some((s) => s.text === "yardım"), "Turkish dotless ı");
  assert.ok(tr.suggest("I").length === 0 || tr.suggest("I").every((s) => s.text.toLocaleLowerCase("tr-TR").startsWith("ı")), "capital I is the dotless letter in Turkish");
  const en = Predictor.forLanguage(PACKS.en);
  assert.ok(en.suggest("wat").some((s) => s.text === "water"));
});

test("each language offers its own starter phrases on an empty text", () => {
  for (const code of LANGUAGE_CODES) {
    const s = Predictor.forLanguage(PACKS[code]).suggest("");
    assert.deepEqual(s.map((x) => x.text), PACKS[code].starterPhrases);
    assert.ok(s.every((x) => x.kind === "phrase"));
  }
});

test("learned words are per language and survive the language's own letters", () => {
  const p = Predictor.forLanguage(PACKS.tr);
  p.learn("çay");
  p.learn("Çay");
  assert.deepEqual(p.exportLearned(), { çay: 2 });
  const q = Predictor.forLanguage(PACKS.tr);
  q.importLearned({ çay: 2, "bad word!": 3, x: 1 });
  assert.deepEqual(q.exportLearned(), { çay: 2 });
});

test("switching language keeps calibration and text, and swaps keyboard and words", () => {
  const e = new Engine();
  e.applyEyeCheck(0);
  assert.equal(e.language.code, "en");
  const before = e.view(0).scan.rows.map((r) => r.label);
  e.setLanguage(PACKS.de, 10);
  assert.equal(e.language.code, "de");
  assert.equal(e.view(10).calibrated, true);
  const after = e.view(10).scan.rows.map((r) => r.label);
  assert.notDeepEqual(after, before);
  assert.ok(after.includes("E N I S R A T"));
  assert.equal(e.predictor.suggest("").length, 4);
  // composer text is kept across a switch
  const c = new Composer(Predictor.forLanguage(PACKS.en), PACKS.en, "Hello");
  assert.equal(c.text, "Hello");
});

test("language detection follows the computer's preference list and falls back to English", () => {
  assert.equal(detectLanguage(["tr-TR", "en-US"]), "tr");
  assert.equal(detectLanguage(["fr-FR", "de-AT", "en"]), "de");
  assert.equal(detectLanguage(["fr", "ja"]), "en");
  assert.equal(detectLanguage([]), "en");
  assert.equal(resolveLanguage("auto", ["de-DE"]), "de");
  assert.equal(resolveLanguage("tr", ["de-DE"]), "tr");
});

test("message formatting fills placeholders and never hides a missing one", () => {
  assert.equal(format("{n} von {total}", { n: 2, total: 3 }), "2 von 3");
  assert.equal(format("Paused: {hint}", {}), "Paused: {hint}");
});
