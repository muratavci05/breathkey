import type { FaceRect } from "../core/writer-match.ts";
import type { WriterState } from "./writer-camera.ts";
import type { EyeFrameTime, FaceBox } from "../core/types.ts";

export type CameraResolution = "720p" | "1080p";

export type SourceStatus = "starting" | "running" | "sim-running";

export interface SourceHandlers {
  /** SmartSpectra ValidationCode integer. */
  validation(code: number): void;
  /** A progress report; the app turns the code into text in the person's language. */
  status(code: SourceStatus): void;
  error(message: string, retryable: boolean): void;
  /** A live camera preview stream, when the source has one. */
  stream?(stream: MediaStream): void;
  writerState?(state: WriterState): void;
  writerPreview?(frame: HTMLCanvasElement, faces: readonly FaceRect[]): void;
  /**
   * The SDK's blink detection. It marks the blink event only (a 2 s closure shows as ~0.15 s), so it
   * is shown and recorded in the test panel but never drives a key press: `eyeOpenness` does.
   */
  blink?(tUs: number, detected: boolean): void;
  /** The followed face's eye aspect ratio from its landmarks, each frame (null: no usable eyes in this frame). */
  eyeOpenness?(tUs: number, ear: number | null, frameTime?: EyeFrameTime): void;
  /** The SDK could no longer associate the face with the previous tracked face. */
  subjectInterrupted?(): void;
  /** Where the followed face is in the picture (the patient lock). */
  face?(box: FaceBox): void;
}

export interface SignalSource {
  readonly kind: "sdk" | "sim";
  start(handlers: SourceHandlers): Promise<void>;
  stop(): Promise<void>;
  /** Release camera-processing capacity while the eye keyboard is paused for speech. */
  setSpeechActive?(active: boolean): void;
  /** Adjust recognition pacing while a local speech preview is being synthesized. */
  setSpeechPreparing?(preparing: boolean): void;
  /** Durations (ms) of the local face checks since the last call. */
  takeCheckTimes?(): number[];
  /** Simulator only: eyes closed while the B key is held. */
  setEyesClosed?(closed: boolean): void;
  /** Simulator only: someone else leans in and the camera follows them while the N key is held. */
  setSomeoneElse?(on: boolean): void;
}

/** The simulated patient's face box (1280×720 picture) and a visitor who leans in beside them. */
const SIM_PATIENT = { cx: 640, cy: 330, w: 250, h: 310 };
const SIM_VISITOR = { cx: 1010, cy: 300, w: 320, h: 400 };

/** Real-time simulated face and eye state for demos and UI tests. */
export class SimulatedSource implements SignalSource {
  readonly kind = "sim" as const;
  #timer: ReturnType<typeof setInterval> | undefined;
  #eyesClosed = false;
  #closedAtFrame = 0;
  #produced = 0;
  #someoneElse = false;
  #lastWho = false;
  #h: SourceHandlers | null = null;

  async start(h: SourceHandlers): Promise<void> {
    this.#h = h;
    h.status("sim-running");
    h.validation(0);
    const t0 = performance.now();
    let produced = 0;
    this.#timer = setInterval(() => {
      const due = Math.floor(((performance.now() - t0) / 1000) * 15);
      while (produced < due) {
        const timestampUs = Math.round((performance.timeOrigin + t0 + produced * 1000 / 15) * 1000);
        // one face box and one eye state per frame, like the SDK's face metrics
        const who = this.#someoneElse ? SIM_VISITOR : SIM_PATIENT;
        const jitter = Math.sin(produced / 7) * 4;
        const reset = this.#someoneElse !== this.#lastWho;
        this.#lastWho = this.#someoneElse;
        h.face?.({ tUs: timestampUs, cx: who.cx + jitter, cy: who.cy - jitter, w: who.w, h: who.h, reset });
        // Like the real camera: the lids stay close together for as long as the eyes are shut, while the
        // SDK's blink metric only flags the first few frames of a closure.
        const closedFor = this.#eyesClosed ? produced - this.#closedAtFrame : -1;
        h.eyeOpenness?.(timestampUs, this.#eyesClosed ? 0.07 + Math.abs(jitter) * 0.004 : 0.29 + jitter * 0.004);
        h.blink?.(timestampUs, closedFor >= 0 && closedFor < 3);
        produced++;
        this.#produced = produced;
      }
    }, 33);
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#h = null;
  }

  setEyesClosed(closed: boolean): void {
    if (closed && !this.#eyesClosed) this.#closedAtFrame = this.#produced;
    this.#eyesClosed = closed;
  }

  setSomeoneElse(on: boolean): void {
    if (on === this.#someoneElse) return;
    this.#someoneElse = on;
    // two people in view, like the SDK reports it; back to OK when the visitor leaves
    this.#h?.validation(on ? 2 : 0);
  }
}
