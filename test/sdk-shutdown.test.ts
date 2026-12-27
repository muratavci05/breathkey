import { test } from "node:test";
import assert from "node:assert/strict";
import { trackSessions } from "../src/main/sdk-shutdown.ts";

class FakeSdk {
  release: () => void = () => {};
  start(): string {
    return "started";
  }
  destroy(): Promise<void> {
    return new Promise((resolve) => {
      this.release = resolve;
    });
  }
}

test("quit waits for started sessions and their native teardown", async () => {
  const tracker = trackSessions(FakeSdk as never);
  assert.equal(await tracker.settled(10), true, "nothing started: quit at once");

  const sdk = new FakeSdk();
  assert.equal(sdk.start(), "started");
  assert.equal(tracker.busy, 1);
  assert.equal(await tracker.settled(30, 5), false, "a live session holds the quit");

  const done = sdk.destroy();
  assert.equal(tracker.busy, 1, "teardown still running");
  const waiting = tracker.settled(1000, 5);
  sdk.release();
  await done;
  assert.equal(await waiting, true);
  assert.equal(tracker.busy, 0);
});

test("a failing teardown does not block the quit forever", async () => {
  class Broken extends FakeSdk {
    override destroy(): Promise<void> {
      return Promise.reject(new Error("native error"));
    }
  }
  const tracker = trackSessions(Broken as never);
  const sdk = new Broken();
  sdk.start();
  await assert.rejects(sdk.destroy());
  assert.equal(await tracker.settled(200, 5), true);
});
