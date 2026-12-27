import assert from "node:assert/strict";
import { test } from "node:test";
import { SpeechPreparation } from "../src/main/speech-preparation.ts";

test("confirmation reuses the exact prepared draft, including language and voice", async () => {
  const speech = new SpeechPreparation();
  const audio = Buffer.from("Baba");
  let renders = 0;
  const render = async () => { renders++; return audio; };
  speech.prepare("tr:F1:Baba", render);
  assert.equal(await speech.confirm("tr:F1:Baba", render, () => true), audio);
  assert.equal(await speech.confirm("tr:F1:Baba", render, () => true), audio);
  assert.equal(renders, 1);
  await speech.confirm("de:M1:Baba", render, () => true);
  assert.equal(renders, 2);
});

test("queued drafts skipped after edits and canceled confirmations never reach synthesis", async () => {
  const speech = new SpeechPreparation();
  let unblock!: () => void;
  const busy = new Promise<void>((resolve) => { unblock = resolve; });
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  speech.prepare("initial", async () => { started(); await busy; return Buffer.from("initial"); });
  await entered;
  const unexpected = async () => assert.fail("Stale text reached synthesis");
  speech.prepare("discarded edit", unexpected);
  let active = true;
  const canceled = speech.confirm("canceled confirmation", unexpected, () => active);
  active = false;
  speech.clear();
  const exact = Buffer.from("confirmed");
  const spoken = speech.confirm("confirmed", async () => exact, () => true);
  speech.prepare("next draft", async () => Buffer.from("next draft"));
  unblock();
  assert.equal(await canceled, null);
  assert.equal(await spoken, exact);
});


test("an obsolete synthesis is canceled so an explicitly confirmed message can begin", async () => {
  let cancel!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let cancellations = 0;
  const speech = new SpeechPreparation(() => {
    cancellations++;
    cancel();
  });
  const background = speech.prepare("old", () => new Promise<Buffer | null>((resolve) => {
    cancel = () => resolve(null);
    entered();
  }));
  await started;
  const audio = Buffer.from("new");
  assert.equal(await speech.confirm("new", async () => audio, () => true), audio);
  assert.equal(await background, null);
  assert.equal(cancellations, 1);
});
