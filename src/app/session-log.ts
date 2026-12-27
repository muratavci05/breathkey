import type { EyeClosureDetector } from "../core/eye-openness.ts";
import type { AppContext } from "./app-context.ts";

/** Terminal lines that explain a session afterwards. Derived numbers only, never text or images. */
export class SessionLog {
  readonly #app: AppContext;
  readonly #detector: EyeClosureDetector;
  #codes: { since: number; raw: Map<number, number>; reasons: Map<string, number> } = { since: 0, raw: new Map(), reasons: new Map() };
  /** Page time the current eye closure began. */
  #closedAt: number | null = null;
  /** Lowest lid gap (share of the open-eye level) during the current closure. */
  #minShare = 1;

  constructor(app: AppContext, detector: EyeClosureDetector) {
    this.#app = app;
    this.#detector = detector;
  }

  /** Forget an unfinished closure. */
  reset(): void {
    this.#closedAt = null;
  }

  /**
   * Every 3 s, one terminal line with the camera's raw validation codes and what the app made of them
   * (the gate's reason, sampled at each code), so a stuck setup step can be explained from the log.
   */
  codes(code: number, now: number, where: string): void {
    const raw = this.#codes.raw;
    raw.set(code, (raw.get(code) ?? 0) + 1);
    const reason = this.#app.engine.signalReason(now);
    const seen = this.#codes.reasons;
    seen.set(reason, (seen.get(reason) ?? 0) + 1);
    if (now - this.#codes.since < 3000) return;
    const list = (m: Map<string | number, number>) => [...m].map(([k, n]) => `${k}×${n}`).join(" ");
    const open = this.#detector.openLevel;
    const eyes = open === null ? "eyes not measured yet" : `open-eye ratio ${open.toFixed(3)}`;
    const checks = (this.#app.source?.takeCheckTimes?.() ?? []).sort((a, b) => a - b);
    const face = checks.length === 0 ? "" : ` | face checks ${checks.length}, median ${Math.round(checks[checks.length >> 1] as number)} ms, slowest ${Math.round(checks.at(-1) as number)} ms`;
    console.info(`[BreathKey] camera codes ${list(raw)} | app ${list(seen)} | ${eyes} | ${where}${face}`);
    this.#codes = { since: now, raw: new Map(), reasons: new Map() };
  }

  /** One terminal line per eye closure the camera reported: how long it lasted and what the camera said. */
  eyes(closed: boolean, wasClosed: boolean, now: number, sampleMs: number, where: string): void {
    if (closed && !wasClosed) {
      this.#closedAt = sampleMs;
      this.#minShare = 1;
    }
    const share = this.#detector.share;
    if (closed && share !== null) this.#minShare = Math.min(this.#minShare, share);
    if (closed || !wasClosed || this.#closedAt === null) return;
    const ms = Math.round(sampleMs - this.#closedAt);
    this.#closedAt = null;
    const lids = `lids down to ${Math.round(this.#minShare * 100)}% of open`;
    console.info(`[BreathKey] eyes closed ${ms} ms (${lids}; ${where}; camera ${this.#app.engine.signalReason(now)}; patient ${this.#app.engine.view(now).patient})`);
  }
}
