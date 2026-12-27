import assert from "node:assert/strict";
import { test } from "node:test";
import { startSupertonic } from "../src/main/supertonic.ts";

const utterance = { text: "Ich brauche Wasser.", style: "F1", lang: "de" } as const;

const wav = Buffer.alloc(46);
wav.write("RIFF", 0);
wav.write("WAVE", 8);

test("successive utterances reuse the same speech worker", async () => {
  const worker = startSupertonic(process.execPath, ["--input-type=module", "-e", `
    import { createInterface } from "node:readline";
    let count = 0;
    for await (const line of createInterface({ input: process.stdin })) {
      const phrase = JSON.parse(line).text;
      console.log(++count === Number(phrase) ? "wav ${wav.toString("base64")}" : "error");
    }
  `]);
  try {
    assert.deepEqual(await worker.render({ ...utterance, text: "1" }), wav);
    assert.deepEqual(await worker.render({ ...utterance, text: "2" }), wav);
  } finally {
    await worker.stop();
  }
  assert.equal(worker.running, false);
});

test("exit during synthesis settles the pending request", async () => {
  const worker = startSupertonic(process.execPath, ["--input-type=module", "-e", `
    process.stdin.once("data", () => process.exit(1));
  `]);
  try {
    assert.equal(await worker.render(utterance), null);
    assert.equal(worker.running, false);
  } finally {
    await worker.stop();
  }
});
