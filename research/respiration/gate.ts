import type { GateOptions } from "../../src/core/gate.ts";

/**
 * The real SDK's trace is not usable right after its first sample. In a recording it started at about
 * -19, then -11, -2.7, -0.6 over the first 12 s before it settled near zero. A calibration or a
 * press during that time would be measured against a huge false "resting" swing, so with the real SDK
 * the gate stays closed ("getting the signal ready") for this long after the first sample.
 */
export const SDK_SETTLE_MS = 12_000;

/** Gate timing for the real SmartSpectra SDK (the simulator and the unit tests need none of it). */
export const SDK_GATE: Partial<GateOptions> = { warmupMs: SDK_SETTLE_MS, disturbanceHoldMs: 12_000, validationStaleAfterMs: 1500 };

