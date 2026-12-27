import { takeWriterWorker } from "./writer-worker-client.ts";
import { EyeFrameClock } from "../core/eye-frame-clock.ts";
import type { EyeFrameTime } from "../core/types.ts";
import { matchWriter, WriterConflict, type FaceRect, type WriterCandidate, type WriterObservation } from "../core/writer-match.ts";

export type WriterState = "loading" | "choose" | "checking" | WriterObservation;

const MAX_FRAME_AGE_MS = 490;
const SDK_HOLD_FRAME_MS = 1100;
const MAX_CHOICE_AGE_MS = 950;
const ANALYSIS_INTERVAL_MS = 100;
const SPEECH_PREPARATION_INTERVAL_MS = 180;
const SDK_FRAME_INTERVAL_MS = 1000 / 30;

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("BreathKey could not create the local face preview.");
  return ctx;
}

/** Only an already verified snapshot can be copied into the SDK's camera stream. */
export class WriterCamera {
  readonly #video = document.createElement("video");
  readonly #snapshot = document.createElement("canvas");
  readonly #approved = document.createElement("canvas");
  readonly #output = document.createElement("canvas");
  readonly #scene = context(this.#snapshot);
  readonly #crop = context(this.#approved);
  readonly #feed = context(this.#output);
  readonly #onState: (state: WriterState) => void;
  readonly #onPreview: (frame: HTMLCanvasElement, faces: readonly FaceRect[]) => void;
  #state: WriterState = "loading";
  #reference: Float32Array | null = null;
  #faces: WriterCandidate[] = [];
  #seenAt = -Infinity;
  #approvedAt = -Infinity;
  #matchCount = 0;
  readonly #conflict = new WriterConflict();
  #writerPosition: FaceRect | undefined;
  #trustedSinceUs = Infinity;
  #sampling: ReturnType<typeof setTimeout> | undefined;
  #outputTimer: ReturnType<typeof setInterval> | undefined;
  #stream: MediaStream | null = null;
  #outputTrack: CanvasCaptureMediaStreamTrack | null = null;
  readonly #frameClock = new EyeFrameClock();
  #stopped = false;
  #speechActive = false;
  #speechPreparing = false;
  #analysisGeneration = 0;
  #keepApprovedUntil = -Infinity;
  #checkMs: number[] = [];
  #worker: ReturnType<typeof takeWriterWorker>["worker"] | null = null;
  #resolveReady: (ready: boolean) => void = () => undefined;
  readonly ready = new Promise<boolean>((resolve) => { this.#resolveReady = resolve; });

  constructor(onState: (state: WriterState) => void, onPreview: (frame: HTMLCanvasElement, faces: readonly FaceRect[]) => void) {
    this.#onState = onState;
    this.#onPreview = onPreview;
    this.#video.muted = true;
    this.#video.playsInline = true;
    this.#output.width = this.#approved.width = 640;
    this.#output.height = this.#approved.height = 480;
  }

  async start(camera: MediaStream, onError: (error: unknown) => void): Promise<MediaStream | null> {
    this.#onState("loading");
    this.#video.srcObject = camera;
    const { worker, ready } = takeWriterWorker();
    this.#worker = worker;
    try {
      await Promise.all([ready, this.#video.play()]);
    } catch (error) {
      if (this.#stopped) return null;
      this.stop();
      throw error;
    }
    if (this.#stopped) return null;
    this.#stream = this.#output.captureStream(0);
    this.#outputTrack = this.#stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined ?? null;
    if (!this.#outputTrack || typeof this.#outputTrack.requestFrame !== "function") {
      this.stop();
      throw new Error("The verified camera stream could not start.");
    }
    const fail = (error: unknown) => {
      if (this.#stopped) return;
      this.stop();
      onError(error);
    };
    this.#outputTimer = setInterval(() => {
      try {
        this.#sendFrame();
      } catch (error) {
        fail(error);
      }
    }, SDK_FRAME_INTERVAL_MS);
    const loop = async () => {
      if (this.#stopped) return;
      const began = performance.now();
      try {
        if (!this.#speechActive) await this.#observe((frame) => worker.detect(frame));
      } catch (error) {
        fail(error);
        return;
      }
      if (!this.#stopped) {
        const interval = this.#speechPreparing ? SPEECH_PREPARATION_INTERVAL_MS : ANALYSIS_INTERVAL_MS;
        const delay = Math.max(0, interval - (performance.now() - began));
        this.#sampling = setTimeout(() => void loop(), delay);
      }
    };
    void loop();
    return this.#stream;
  }

  setSpeechPreparing(preparing: boolean): void {
    this.#speechPreparing = preparing;
  }

  /**
   * Leave the raw preview running and suspend local recognition while speech
   * plays. A new verified frame is required before input returns.
   */
  setSpeechActive(active: boolean): void {
    if (this.#stopped || this.#speechActive === active) return;
    this.#speechActive = active;
    this.#analysisGeneration++;
    if (active) {
      this.#approvedAt = -Infinity;
      this.#frameClock.sent(Date.now(), null);
      this.#discard("missing");
    } else {
      this.#keepApprovedUntil = performance.now() + SDK_HOLD_FRAME_MS;
    }
  }

  select(index: number): boolean {
    const face = this.#faces[index];
    if (this.#stopped || this.#reference || !face || performance.now() - this.#seenAt > MAX_CHOICE_AGE_MS) return false;
    this.#reference = face.descriptor.slice();
    this.#writerPosition = face.rect;
    this.#faces = [];
    this.#setState("checking");
    return true;
  }

  accepts(timestampUs: number): boolean {
    return this.usable && Number.isFinite(timestampUs) && timestampUs >= this.#trustedSinceUs;
  }

  eyeFrameTime(timestampUs: number): EyeFrameTime | null {
    return this.accepts(timestampUs) ? this.#frameClock.forMetric(timestampUs) : null;
  }

  /** How long the face checks took since the last call. A slow check delays or loses eye closures. */
  takeCheckTimes(): number[] {
    const times = this.#checkMs;
    this.#checkMs = [];
    return times;
  }

  get usable(): boolean {
    return !this.#stopped && !this.#speechActive && this.#state === "matched" && performance.now() - this.#approvedAt <= MAX_FRAME_AGE_MS;
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#resolveReady(false);
    clearTimeout(this.#sampling);
    clearInterval(this.#outputTimer);
    this.#worker?.close();
    this.#worker = null;
    this.#stream?.getTracks().forEach((track) => track.stop());
    this.#stream = null;
    this.#outputTrack = null;
    this.#video.srcObject = null;
    this.#reference?.fill(0);
    this.#reference = null;
    this.#writerPosition = undefined;
    this.#faces = [];
    this.#snapshot.width = this.#approved.width = this.#output.width = 1;
  }

  async #observe(detect: (frame: HTMLCanvasElement) => Promise<WriterCandidate[]>): Promise<void> {
    const { videoWidth, videoHeight } = this.#video;
    if (!videoWidth || !videoHeight || this.#video.readyState < 2) return;
    const width = Math.min(videoWidth, 960);
    const height = Math.round(videoHeight * width / videoWidth);
    if (this.#snapshot.width !== width || this.#snapshot.height !== height) {
      this.#snapshot.width = width;
      this.#snapshot.height = height;
    }
    const now = performance.now();
    const generation = this.#analysisGeneration;
    this.#scene.drawImage(this.#video, 0, 0, width, height);
    const faces = await detect(this.#snapshot);
    this.#checkMs = [...this.#checkMs.slice(-99), performance.now() - now];
    if (this.#stopped || this.#speechActive || generation !== this.#analysisGeneration) return;
    if (performance.now() - now > MAX_FRAME_AGE_MS) {
      if (!this.#reference) {
        this.#faces = [];
        this.#onPreview(this.#snapshot, []);
        return;
      }
      this.#conflict.isConfirmed("missing", now);
      return this.#discard("missing");
    }
    if (!this.#reference) {
      this.#setState("choose");
      // This timestamp belongs to the displayed choice. Live output still needs fresh matches.
      this.#seenAt = performance.now();
      this.#faces = faces.sort((left, right) => right.rect.x - left.rect.x);
      this.#onPreview(this.#snapshot, this.#faces.map(({ rect }) => rect));
      return;
    }
    const result = matchWriter(this.#reference, faces, width, height, this.#writerPosition);
    const confirmedConflict = this.#conflict.isConfirmed(result.state, now);
    if (result.state !== "matched") return this.#discard(confirmedConflict ? result.state : "missing");
    if (++this.#matchCount < 2) return;
    const part = result.crop;
    // Match the old facial scale while filling the surrounding pixels ourselves.
    const scale = Math.min(425 / part.width, 315 / part.height);
    const w = part.width * scale;
    const h = part.height * scale;
    this.#crop.fillStyle = "#000";
    this.#crop.fillRect(0, 0, 640, 480);
    this.#crop.drawImage(this.#snapshot, part.x, part.y, part.width, part.height, (640 - w) / 2, (480 - h) / 2, w, h);
    this.#writerPosition = part;
    this.#approvedAt = now;
    if (this.#state !== "matched") this.#trustedSinceUs = Date.now() * 1000;
    this.#setState("matched");
    this.#resolveReady(true);
  }

  #sendFrame(): void {
    const now = performance.now();
    // The native graph requires its usual frame cadence, including during speech.
    // Held frames keep processing alive but cannot be accepted as user input.
    if (this.#state === "matched" && !this.usable) this.#discard("missing");
    // The SDK stamps its results with the system clock. performance.timeOrigin is fixed when the page opens and
    // drifts away from that clock as macOS corrects it: after half an hour every measurement was rejected.
    this.#frameClock.sent(Date.now(), this.usable ? this.#approvedAt : null);
    this.#outputTrack?.requestFrame();
    if (this.#speechActive || now <= this.#keepApprovedUntil || now - this.#approvedAt <= SDK_HOLD_FRAME_MS) {
      this.#feed.drawImage(this.#approved, 0, 0);
      return;
    }
    this.#feed.fillStyle = "#000";
    this.#feed.fillRect(0, 0, 640, 480);
  }

  #discard(state: Exclude<WriterObservation, "matched">): void {
    this.#trustedSinceUs = Infinity;
    this.#matchCount = 0;
    this.#setState(state);
  }

  #setState(state: WriterState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#onState(state);
  }
}
