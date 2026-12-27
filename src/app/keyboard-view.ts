import type { ViewState } from "../core/engine.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";

/** Draws the scanned keyboard. The page changes only when the keys or the highlight change. */
export class KeyboardView {
  readonly #app: AppContext;
  #structure = "";
  #position = "";
  #open = false;
  #soundAt = 0;

  constructor(app: AppContext) {
    this.#app = app;
  }

  /** Build the keys again on the next frame. */
  invalidate(): void {
    this.#structure = "";
  }

  render(view: ViewState, now: number): void {
    // keyboard DOM (rebuilt only when its structure changes)
    const sig = view.scan.rows.map((r) => `${r.id}:${r.items.map((i) => i.label).join(",")}`).join("|");
    const kb = $("keyboard");
    const rebuilt = sig !== this.#structure;
    if (rebuilt) {
      this.#structure = sig;
      kb.replaceChildren(
        ...view.scan.rows.map((row) => {
          const el = document.createElement("div");
          el.className = "krow";
          if (row.id === "suggest" || row.id === "question") el.classList.add(row.id);
          el.setAttribute("aria-label", row.label);
          for (const it of row.items) {
            const k = document.createElement("span");
            k.className = `key${it.label.length > 2 ? " wide" : ""}`;
            k.textContent = it.label;
            el.append(k);
          }
          return el;
        }),
      );
    }
    const { level, row, item, asleep } = view.scan;
    const scanKey = `${asleep}-${level}-${row}-${item}`;
    if (rebuilt || scanKey !== this.#position || view.gate.open !== this.#open) {
      this.#open = view.gate.open;
      kb.querySelectorAll<HTMLElement>(".krow").forEach((r, ri) => {
        r.classList.toggle("active", view.gate.open && !asleep && level === "row" && ri === row);
        r.classList.toggle("open", view.gate.open && !asleep && level === "item" && ri === row);
        r.querySelectorAll<HTMLElement>(".key").forEach((k, ki) =>
          k.classList.toggle("lit", view.gate.open && !asleep && level === "item" && ri === row && ki === item));
      });
    }
    if (scanKey !== this.#position) {
      this.#position = scanKey;
      // Safety net for small windows: the highlighted row must always be visible.
      kb.querySelectorAll<HTMLElement>(".krow")[row]?.scrollIntoView({ block: "nearest", behavior: "auto" });
      if (!asleep && this.#app.cfg.soundFeedback && now - this.#soundAt > 200) {
        this.#app.sound.step();
        this.#soundAt = now;
      }
    }
  }
}
