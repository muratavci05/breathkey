import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Metrics } from "@smartspectra/node-sdk/messages";
import { build } from "esbuild";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("the split renderer bundle opens a stream and decodes the SmartSpectra payload", async (t) => {
  const outdir = mkdtempSync(join(tmpdir(), "breathkey-sdk-test-"));
  t.after(() => rmSync(outdir, { recursive: true, force: true }));
  await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["src/app/sdk-source.ts"],
    bundle: true,
    platform: "browser",
    loader: { ".bin": "binary" },
    format: "esm",
    splitting: true,
    target: "es2023",
    outExtension: { ".js": ".mjs" },
    outdir,
  });

  // Exercise the real compiled SDK against an in-memory stream and bridge.
  class TestStream {
    stops = 0;
    readonly track = Object.assign(new EventTarget(), {
      clone: () => ({ stop() {} }),
      stop: () => { this.stops++; },
    });
    getTracks() { return [this.track]; }
    getVideoTracks() { return this.getTracks(); }
  }

  type BridgePacket = { kind: string; replyId?: number; options?: { requestedMetrics?: number[]; enableTelemetry?: boolean } };
  let receive: (packet: Record<string, unknown>) => void = () => {};
  let configured: BridgePacket["options"];
  let startReply: ((packet: BridgePacket) => void) | null = null;
  let capture: () => Promise<TestStream> = async () => new TestStream();
  let destroyed = 0;
  const streams: TestStream[] = [];
  const requestedVideo: Array<MediaStreamConstraints["video"]> = [];
  const globals = {
    window: { __smartspectraBridge: {
      attach() {},
      close() {},
      onMessage(callback: typeof receive) { receive = callback; },
      postMessage(packet: BridgePacket) {
        if (packet.kind === "configure") configured = packet.options;
        if (packet.kind === "start") {
          if (startReply) startReply(packet);
          else receive({ kind: "ack", replyId: packet.replyId, ok: true });
        }
        if (packet.kind === "destroy") destroyed++;
      },
    } },
    navigator: { mediaDevices: { async getUserMedia(constraints: MediaStreamConstraints) {
      assert.equal(constraints.audio, false);
      requestedVideo.push(constraints.video);
      const stream = await capture();
      streams.push(stream);
      return stream;
    } } },
    MediaStream: TestStream,
    MediaStreamTrackProcessor: class {
      readonly readable = new ReadableStream({ start(controller) { controller.close(); } });
    },
    OffscreenCanvas: class {
      getContext() { return {}; }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key));
  }

  const moduleUrl = pathToFileURL(join(outdir, "sdk-source.mjs")).href;
  const { SdkSource } = await import(moduleUrl) as typeof import("../src/app/sdk-source.ts");
  const payload = Metrics.encode({
    breathing: { upperTrace: [{ value: 0.5, timestamp: 5000 }, { value: 0.5, timestamp: 5000 }] },
    face: { landmarks: [{ timestamp: 5001, value: [{ x: 1, y: 1 }, { x: 2, y: 3 }, { x: 5, y: 8 }] }], blinking: [{ detected: true, timestamp: 5100 }] },
  }).finish();
  for (const face of [false, true]) {
    const source = new SdkSource("local-test-key", { face, resolution: face ? "1080p" : "720p" });
    const eyes: unknown[] = [];
    const blinks: unknown[] = [];
    const statuses: string[] = [];
    try {
      await source.start({
        eyeOpenness: (tUs, ear) => eyes.push([tUs, ear]),
        validation: () => {},
        error: (message) => assert.fail(message),
        status: (status) => statuses.push(status),
        blink: (tUs, detected) => blinks.push([tUs, detected]),
      });
      assert.deepEqual(requestedVideo.at(-1), {
        width: { ideal: face ? 1920 : 1280 },
        height: { ideal: face ? 1080 : 720 },
        frameRate: { ideal: 30 },
        facingMode: "user",
      });
      assert.deepEqual(configured?.requestedMetrics, face ? [11, 12] : [11]);
      assert.equal(configured?.enableTelemetry, false);
      assert.deepEqual(statuses, ["starting", "running"]);
      receive({ kind: "metrics", buffer: payload });
      receive({ kind: "metrics", buffer: payload });
      assert.deepEqual(eyes, [[5001, null]]);
      assert.deepEqual(blinks, face ? [[5100, true]] : []);
    } finally {
      await source.stop();
    }
    assert.equal(streams.at(-1)?.stops, 1);
  }

  const errors: string[] = [];
  const statuses: string[] = [];
  const handlers = {
    validation() {},
    error: (message: string) => errors.push(message),
    status: (status: string) => statuses.push(status),
  };
  await t.test("closing while capture is pending releases the late camera", async () => {
    const entered = deferred<void>();
    const pending = deferred<TestStream>();
    capture = () => {
      entered.resolve();
      return pending.promise;
    };
    const source = new SdkSource("local-test-key");
    const start = source.start(handlers);
    await entered.promise;
    const before = destroyed;
    await source.stop();
    const late = new TestStream();
    pending.resolve(late);
    await start;
    assert.equal(late.stops, 1);
    assert.deepEqual(statuses, []);
    assert.equal(destroyed, before);
    capture = async () => new TestStream();
  });

  await t.test("closing before the SDK acknowledges start cancels the startup", async () => {
    const entered = deferred<BridgePacket>();
    startReply = (packet) => entered.resolve(packet);
    const source = new SdkSource("local-test-key");
    const start = source.start(handlers);
    const packet = await entered.promise;
    const before = destroyed;
    await source.stop();
    receive({ kind: "ack", replyId: packet.replyId, ok: true });
    await start;
    assert.equal(streams.at(-1)?.stops, 1);
    assert.deepEqual(statuses.splice(0), ["starting"]);
    assert.equal(destroyed, before + 1);
    startReply = null;
  });

  await t.test("failed start rolls back before the caller handles the error", async () => {
    startReply = (packet) => receive({ kind: "ack", replyId: packet.replyId, ok: false, error: { message: "test failed start" } });
    const before = destroyed;
    const source = new SdkSource("local-test-key");
    await assert.rejects(source.start(handlers), /test failed start/);
    await source.stop();
    assert.equal(streams.at(-1)?.stops, 1);
    assert.equal(destroyed, before + 1);
    startReply = null;
  });

  await t.test("fatal results release hardware once and stale events cannot change the session", async () => {
    for (const reason of ["ended", "metrics", "sdk"]) {
      errors.length = 0;
      const before = destroyed;
      const source = new SdkSource("local-test-key");
      await source.start(handlers);
      const old = receive;
      const stream = streams.at(-1)!;
      const fail = () => {
        if (reason === "ended") stream.track.dispatchEvent(new Event("ended"));
        else if (reason === "metrics") old({ kind: "metrics", buffer: new Uint8Array([0xff]) });
        else old({ kind: "error", code: 123, message: "key: local-test-key", retryable: false });
      };
      fail();
      fail();
      await source.stop();
      assert.equal(errors.length, 1);
      assert.equal(errors[0]?.includes("local-test-key"), false);
      assert.equal(destroyed, before + 1);
      assert.equal(stream.stops, 1);
    }

    for (let i = 0; i < 20; i++) {
      const source = new SdkSource("local-test-key");
      const before = destroyed;
      await source.start(handlers);
      await Promise.all([source.stop(), source.stop()]);
      assert.equal(destroyed, before + 1);
      assert.equal(streams.at(-1)?.stops, 1);
    }
  });
});
