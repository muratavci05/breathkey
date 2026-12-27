import { WriterCamera } from "./writer-camera.ts";
import { SdkMetrics } from "./sdk-metrics.ts";
import type { CameraResolution, SignalSource, SourceHandlers } from "./source.ts";

/**
 * Adapter for the SmartSpectra renderer SDK (Electron).
 *
 * Privacy posture: telemetry is switched OFF, optional LLM insights are never
 * requested, and only facial metrics are used. Video never
 * leaves the process; the preview stream is only drawn locally.
 */
export class SdkSource implements SignalSource {
  readonly kind = "sdk" as const;
  readonly #apiKey: string;
  #sdk: import("@smartspectra/node-sdk/renderer").SmartSpectraSDK | null = null;
  #stream: MediaStream | null = null;
  #stopped = false;
  #started = false;
  readonly #trackListeners = new AbortController();
  readonly #selectWriter: boolean;
  #writer: WriterCamera | null = null;
  readonly #metrics: SdkMetrics;
  readonly #face: boolean;
  readonly #resolution: CameraResolution;

  /**
   * @param opts.face      also request the SDK's blink metric (the test panel compares it)
   */
  constructor(apiKey: string, opts: { face?: boolean; resolution?: CameraResolution; selectWriter?: boolean } = {}) {
    this.#apiKey = apiKey;
    this.#face = opts.face === true;
    this.#metrics = new SdkMetrics(this.#face);
    this.#selectWriter = opts.selectWriter === true;
    this.#resolution = opts.resolution ?? "720p";
  }

  setSpeechPreparing(preparing: boolean): void {
    this.#writer?.setSpeechPreparing(preparing);
  }

  setSpeechActive(active: boolean): void {
    this.#writer?.setSpeechActive(active);
  }

  takeCheckTimes(): number[] {
    return this.#writer?.takeCheckTimes() ?? [];
  }

  selectWriter(index: number): boolean {
    return this.#writer?.select(index) ?? false;
  }

  async start(h: SourceHandlers): Promise<void> {
    if (this.#stopped || this.#started) return;
    this.#started = true;
    try {
      await this.#open(h);
    } catch (error) {
      // destroy() deliberately rejects an outstanding start acknowledgement.
      if (this.#stopped) return;
      await this.stop();
      throw error;
    }
  }

  async #open(h: SourceHandlers): Promise<void> {
    const { SmartSpectraSDK, MetricType, decodeMetrics } = await import("./sdk-runtime.ts");
    if (this.#stopped) return;
    if (typeof SmartSpectraSDK !== "function" || !MetricType || typeof decodeMetrics !== "function") {
      throw new Error("BreathKey could not load the SmartSpectra renderer SDK.");
    }
    const requestedMetrics: number[] = [MetricType.FACE_LANDMARKS];
    if (this.#face) requestedMetrics.push(MetricType.BLINKING);
    console.info(`[BreathKey] camera metrics requested: face landmarks${this.#face ? " + blinking" : ""}`);
    const [width, height] = this.#resolution === "1080p" ? [1920, 1080] : [1280, 720];
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 }, facingMode: "user" },
    });
    if (this.#stopped) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.#stream = stream;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        this.#fail(h, "The camera stream ended.");
      }, { once: true, signal: this.#trackListeners.signal });
    }
    h.stream?.(stream);
    if (this.#stopped) return;
    let sdkStream = stream;
    if (this.#selectWriter) {
      const writer = new WriterCamera(
        (state) => {
          h.writerState?.(state);
          if (state === "missing" || state === "ambiguous" || state === "other") h.subjectInterrupted?.();
        },
        (frame, faces) => h.writerPreview?.(frame, faces),
      );
      this.#writer = writer;
      const verified = await writer.start(stream, () => this.#fail(h, "The local face tracker stopped. Restart the camera to try again."));
      if (!verified || !await writer.ready || this.#stopped) return;
      sdkStream = verified;
    }
    const sdk = new SmartSpectraSDK({
      apiKey: this.#apiKey,
      requestedMetrics,
      enableTelemetry: false,
    });
    this.#sdk = sdk;

    sdk.useMediaStream(sdkStream);
    sdk.on("validationStatus", (code: number, tUs: number) => {
      if (this.#stopped || (this.#writer && !this.#writer.accepts(tUs))) return;
      try {
        h.validation(code);
      } catch {
        this.#fail(h, "BreathKey could not process the camera status.");
      }
    });
    sdk.on("error", (code: number, message: string, retryable: boolean) => {
      if (this.#stopped) return;
      const clean = this.#apiKey ? message.replaceAll(this.#apiKey, "[redacted]") : message;
      const detail = `${clean} (code ${code})`;
      if (retryable) h.error(detail, true);
      else this.#fail(h, detail);
    });
    sdk.on("metrics", (buf: Uint8Array) => {
      if (this.#stopped || (this.#writer && !this.#writer.usable)) return;
      let m: ReturnType<typeof decodeMetrics>;
      try {
        m = decodeMetrics(buf);
      } catch {
        this.#fail(h, "The camera SDK returned unreadable signal data.");
        return;
      }
      try {
        this.#metrics.feed(m, h, this.#writer);
      } catch {
        this.#fail(h, "BreathKey could not process the camera signal.");
      }
    });
    h.status("starting");
    if (this.#stopped) return;
    await sdk.start();
    if (!this.#stopped) h.status("running");
  }

  #fail(h: SourceHandlers, message: string): void {
    if (this.#stopped) return;
    void this.stop();
    h.error(message, false);
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    const sdk = this.#sdk;
    const stream = this.#stream;
    const writer = this.#writer;
    this.#sdk = this.#stream = this.#writer = null;
    this.#trackListeners.abort();
    // Destroy cancels the renderer's pending IPC and retires the native session.
    // The SDK's Electron binding waits for retirement before starting its replacement.
    for (const dispose of [() => sdk?.destroy(), () => writer?.stop(), () => {
      for (const track of stream?.getTracks() ?? []) track.stop();
    }]) {
      try {
        dispose();
      } catch (error) {
        console.error("[BreathKey] A camera resource could not be released.", error);
      }
    }
  }
}
