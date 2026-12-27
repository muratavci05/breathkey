/** Types for the historical respiration experiment. */

/** One point of a breathing movement trace. `tUs` is microseconds (any monotonic epoch). */
export interface TraceSample {
  tUs: number;
  value: number;
}

export interface SwitchEvent {
  type: "select";
  /** When the detector recognised the breath (just after its apex). */
  tUs: number;
  /** Peak deviation divided by the threshold (>= 1). */
  strength: number;
}

export type SwitchState = "settling" | "idle" | "rising" | "refractory" | "suspended";

export interface SwitchSnapshot {
  state: SwitchState;
  /** Polarity-corrected deviation from the slow baseline, in signal units. */
  deviation: number;
  threshold: number;
  /** deviation / threshold, convenient for a UI meter (can exceed 1). */
  level: number;
}
