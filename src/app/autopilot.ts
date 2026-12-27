import type { ViewState } from "../core/engine.ts";
import { PACKS } from "../lang/index.ts";
import type { AppContext } from "./app-context.ts";

const CLOSURE_MS = 1200;

/** Simulated user for design review and self-running demos. It works with the simulator only. */
export class Autopilot {
  readonly #app: AppContext;
  #pressAt = -1;
  #seen = "";

  constructor(app: AppContext) {
    this.#app = app;
  }

  closeEyes(): void {
    const source = this.#app.source;
    if (!source?.setEyesClosed) return;
    source.setEyesClosed(true);
    setTimeout(() => {
      if (this.#app.source === source) source.setEyesClosed?.(false);
    }, CLOSURE_MS);
  }

  get #goal(): string {
    return { en: "hello", de: "hallo", tr: "merhaba" }[this.#app.lang];
  }
  run(now: number, v: ViewState): void {
    const sim = this.#app.source?.setEyesClosed && (() => this.closeEyes());
    if (!sim || !v.gate.open) return;
    const text = v.text.toLocaleLowerCase(PACKS[this.#app.lang].locale);
    const want = text.length < this.#goal.length ? this.#goal[text.length] : "speak";
    const sc = v.scan;
    if (sc.asleep) {
      if (this.#pressAt < 0) this.#pressAt = now + 600;
    } else {
      const row = sc.rows[sc.row];
      const key = `${sc.level}-${sc.row}-${sc.item}-${text}`;
      if (key !== this.#seen) {
        this.#seen = key;
        const match = (it?: { kind: string; label: string }) => !!it && (want === "speak" ? it.kind === "speak" : it.kind === "char" && it.label.toLocaleLowerCase(PACKS[this.#app.lang].locale) === want);
        const hit = sc.level === "row" ? !!row?.items.some(match) : match(row?.items[sc.item]);
        if (hit && this.#pressAt < 0) this.#pressAt = now + 600;
      }
    }
    if (this.#pressAt >= 0 && now >= this.#pressAt) {
      this.#pressAt = -1;
      sim();
    }
  }
}
