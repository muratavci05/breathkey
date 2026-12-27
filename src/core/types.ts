/** Shared, SDK-independent types. The core never imports the SmartSpectra SDK. */

/**
 * Where the face the camera follows is in the picture: the box around its landmarks, in the
 * landmarks' own units (pixels or 0..1, whichever the SDK uses; only ratios are compared).
 */
export interface FaceBox {
  /** Capture time of the frame, in microseconds. */
  tUs: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** The SDK could not link this face to the previously followed face. */
  reset: boolean;
}

/** When the source camera image was captured, on the same clock as the keyboard. */
export interface EyeFrameTime {
  sampleMs: number;
  earliestMs: number;
  latestMs: number;
}

/** Why the safety gate is closed. `ok` means the gate is open. */
export type GateReason =
  | "ok"
  | "speaking"
  | "warming-up"
  | "no-signal"
  | "no-face"
  | "multiple-faces"
  | "subject-interrupted"
  | "not-patient"
  | "confirm-patient"
  | "open-eyes-to-resume"
  | "face-position"
  | "chest-not-visible"
  | "too-dark"
  | "too-bright"
  | "motion"
  | "frame-rate"
  | "camera-tuning";
