import { test } from "node:test";
import assert from "node:assert/strict";
import { knownTranslation } from "../src/core/translation.ts";
import { PACKS } from "../src/lang/index.ts";
import type { LanguageCode } from "../src/core/language.ts";
import { AppleHelper } from "../src/main/apple-helper.ts";
import { LocalTranslation } from "../src/main/local-translation.ts";

test("the built-in communication phrases have reviewed equivalents in every direction", () => {
  const codes: LanguageCode[] = ["tr", "de", "en"];
  for (const from of codes) {
    for (const to of codes) {
      for (let i = 0; i < PACKS[from].starterPhrases.length; i++) {
        assert.equal(knownTranslation(PACKS[from].starterPhrases[i]!, from, to), PACKS[to].starterPhrases[i]);
      }
    }
  }
  assert.equal(knownTranslation("Suya ihtiyacım var.", "tr", "de"), "Ich brauche Wasser.");
  assert.equal(knownTranslation("Bugün dışarı çıkmak istiyorum.", "tr", "de"), null);
  assert.equal(knownTranslation("Baba", "tr", "tr"), "Baba");
});

test("a missing offline translator never returns untranslated text as a successful translation", async () => {
  const translator = new LocalTranslation(new AppleHelper("/no/such/breathkey/translation-helper"));
  assert.equal(await translator.translate("Suya ihtiyacım var", "tr", "de"), "Ich brauche Wasser");
  assert.equal(await translator.translate("Baba", "tr", "de"), null);
  assert.equal(await translator.translate("Baba", "tr", "tr"), "Baba");
});

/** Answers like the native helper: "slow" never answers, "crash" ends the process. */
const FAKE = `
  let started = Date.now() + "-" + process.pid;
  require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const r = JSON.parse(line);
    if (r.text === "crash") process.exit(1);
    if (r.text === "slow") return;
    console.log(JSON.stringify({ id: r.id, text: r.text + "@" + started }));
  });`;

test("one helper process serves successive messages and is replaced after a crash or a timeout", async () => {
  const helper = new AppleHelper(process.execPath, ["-e", FAKE], 1500);
  try {
    const process1 = (await helper.translate("a", "tr", "en"))?.split("@")[1];
    assert.ok(process1);
    assert.equal((await helper.translate("b", "tr", "en"))?.split("@")[1], process1);
    assert.equal(await helper.translate("crash", "tr", "en"), null);
    const process2 = (await helper.translate("c", "tr", "en"))?.split("@")[1];
    assert.ok(process2 && process2 !== process1);
    assert.equal(await helper.translate("slow", "tr", "en"), null);
    assert.match((await helper.translate("d", "tr", "en")) ?? "", /^d@/);
  } finally {
    helper.stop();
  }
});

test("only the current draft is translated, once, and a failure is retried", async () => {
  const asked: string[] = [];
  let fail = false;
  const translator = new LocalTranslation({
    translate: async (text) => {
      asked.push(text);
      return fail ? null : text.toUpperCase();
    },
  });
  translator.warm("tr", "en");
  const outdated = translator.translate("su", "tr", "en");
  const current = translator.translate("susadim", "tr", "en");
  assert.equal(await outdated, null);
  assert.equal(await current, "SUSADIM");
  assert.equal(await translator.translate("susadim", "tr", "en"), "SUSADIM");
  assert.deepEqual(asked, ["Merhaba", "susadim"]);
  fail = true;
  assert.equal(await translator.translate("baba", "tr", "en"), null);
  fail = false;
  assert.equal(await translator.translate("baba", "tr", "en"), "BABA");
});
