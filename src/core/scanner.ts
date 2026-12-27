import type { ItemAction } from "./composer.ts";

export interface ScanItem {
  id: string;
  label: string;
  action: ItemAction;
}

export interface ScanRow {
  id: string;
  label: string;
  items: ScanItem[];
}

export interface ScannerOptions {
  /** How long each row/item stays highlighted. */
  dwellMs: number;
  /** Extra time on the first item after entering a row (the user is still exhaling). */
  firstItemExtraMs: number;
  /** Times a row is scanned before returning to row level. */
  itemLoops: number;
  /** Full row-level passes before scanning sleeps. */
  rowLoops: number;
}

export const DEFAULT_SCANNER: ScannerOptions = {
  dwellMs: 1800,
  firstItemExtraMs: 700,
  itemLoops: 2,
  rowLoops: 3,
};

export interface ScanPosition {
  asleep: boolean;
  level: "row" | "item";
  row: number;
  item: number;
}

interface Stamp extends ScanPosition {
  tMs: number;
}

/**
 * Single-switch row/column scanner with a highlight history.
 *
 * A selection takes a moment to recognise, so it is resolved against the highlight that was
 * active when the person *reacted* (`select(nowMs, atMs)`, where `atMs` defaults to now), not
 * against whatever the scan has moved on to. Eye input freezes the highlight when a closure
 * begins (`holdAt`), which is what makes a held closure land on the item the person was looking at.
 */
export class Scanner {
  #opts: ScannerOptions;
  #rows: ScanRow[] = [];
  #pos: ScanPosition = { asleep: false, level: "row", row: 0, item: 0 };
  #startLevel: ScanPosition["level"] = "row";
  #lastAdvanceMs = 0;
  #holdMs = 0; // extra dwell for the current highlight
  #itemPass = 0;
  #rowPass = 0;
  #paused = false;
  #history: Stamp[] = [];
  #selectionEpochMs = -Infinity;
  #heldAt: number | null = null;

  constructor(opts: Partial<ScannerOptions> = {}) {
    this.#opts = { ...DEFAULT_SCANNER, ...opts };
  }

  get opts(): Readonly<ScannerOptions> {
    return this.#opts;
  }

  configure(patch: Partial<ScannerOptions>): void {
    this.#opts = { ...this.#opts, ...patch };
  }

  get position(): Readonly<ScanPosition> {
    return this.#pos;
  }

  get rows(): readonly ScanRow[] {
    return this.#rows;
  }

  /** Replace the rows (e.g. when suggestions change) keeping the position valid. */
  setRows(rows: ScanRow[], nowMs: number): void {
    const prevId = this.#rows[this.#pos.row]?.id;
    this.#rows = rows.filter((r) => r.items.length > 0);
    if (this.#rows.length === 0) {
      this.#resetHistory(nowMs);
      return;
    }
    const sameIdx = prevId === undefined ? -1 : this.#rows.findIndex((r) => r.id === prevId);
    if (this.#pos.level === "item" && sameIdx >= 0) {
      this.#pos = { ...this.#pos, row: sameIdx, item: Math.min(this.#pos.item, (this.#rows[sameIdx]?.items.length ?? 1) - 1) };
    } else {
      this.#pos = { ...this.#pos, level: "row", row: Math.min(this.#pos.row, this.#rows.length - 1), item: 0 };
    }
    this.#resetHistory(nowMs);
  }

  setPaused(paused: boolean, nowMs: number): void {
    if (paused === this.#paused) return;
    this.#paused = paused;
    if (paused) this.releaseHold(nowMs);
    if (!paused) {
      this.#lastAdvanceMs = nowMs;
      this.#holdMs = this.opts.firstItemExtraMs;
      this.#resetHistory(nowMs);
    }
  }

  /** Start at the first row, or scan the answers of a single-row question directly. */
  start(nowMs: number, level: ScanPosition["level"] = "row"): void {
    this.#startLevel = level;
    this.#pos = { asleep: false, level, row: 0, item: 0 };
    this.#rowPass = 0;
    this.#itemPass = 0;
    this.#lastAdvanceMs = nowMs;
    this.#holdMs = this.opts.firstItemExtraMs;
    this.#resetHistory(nowMs);
  }

  sleep(nowMs: number): void {
    this.#pos = { asleep: true, level: "row", row: 0, item: 0 };
    this.#stamp(nowMs);
  }

  tick(nowMs: number): void {
    if (this.#paused || this.#heldAt !== null || this.#pos.asleep || this.#rows.length === 0) return;
    if (nowMs - this.#lastAdvanceMs < this.opts.dwellMs + this.#holdMs) return;
    this.#lastAdvanceMs = nowMs;
    this.#holdMs = 0;
    if (this.#pos.level === "row") {
      const next = (this.#pos.row + 1) % this.#rows.length;
      if (next === 0 && ++this.#rowPass >= this.opts.rowLoops) {
        this.sleep(nowMs);
        return;
      }
      this.#pos = { ...this.#pos, row: next, item: 0 };
    } else {
      const n = this.#rows[this.#pos.row]?.items.length ?? 1;
      const next = (this.#pos.item + 1) % n;
      if (next === 0 && ++this.#itemPass >= this.opts.itemLoops) {
        if (this.#startLevel === "item") {
          this.sleep(nowMs);
          return;
        }
        this.#pos = { asleep: false, level: "row", row: this.#pos.row, item: 0 };
        this.#holdMs = this.opts.firstItemExtraMs;
      } else {
        this.#pos = { ...this.#pos, item: next };
      }
    }
    this.#stamp(nowMs);
  }

  #stampAt(atMs: number): Stamp | undefined {
    return this.#history.findLast((stamp) => stamp.tMs <= atMs);
  }

  /** Position that was highlighted at `atMs` (clamped to the oldest remembered). */
  positionAt(atMs: number): ScanPosition {
    return this.#stampAt(atMs) ?? this.#history[0] ?? this.#pos;
  }

  get holding(): boolean {
    return this.#heldAt !== null;
  }

  /** The closure must have started on one highlight for the entire observed time interval. */
  holdAt(nowMs: number, earliestMs: number, latestMs: number): boolean {
    if (this.#paused || earliestMs < this.#selectionEpochMs || earliestMs > latestMs || latestMs > nowMs) return false;
    const stamp = this.#stampAt(earliestMs);
    if (!stamp || stamp !== this.#stampAt(latestMs)) return false;
    if (stamp !== this.#history.at(-1)) {
      const { asleep, level, row, item } = stamp;
      this.#pos = { asleep, level, row, item };
      this.#lastAdvanceMs = nowMs;
      this.#holdMs = 0;
      this.#stamp(nowMs);
    }
    this.#heldAt = nowMs;
    return true;
  }

  releaseHold(nowMs: number): void {
    if (this.#heldAt === null) return;
    this.#lastAdvanceMs += Math.max(0, nowMs - this.#heldAt);
    this.#heldAt = null;
  }

  /**
   * Apply a press. `atMs` is the moment the person reacted to; defaults to now. Returns the
   * action to perform, or a navigation/wake action the engine can ignore.
   */
  select(nowMs: number, atMs: number = nowMs): ItemAction {
    if (this.#paused || atMs < this.#selectionEpochMs) return { kind: "back" };
    const at = this.positionAt(atMs);
    if (at.asleep) {
      this.start(nowMs, this.#startLevel);
      return { kind: "wake" };
    }
    const row = this.#rows[at.row];
    if (!row) return { kind: "back" };
    if (at.level === "row") {
      this.#pos = { asleep: false, level: "item", row: at.row, item: 0 };
      this.#itemPass = 0;
      this.#lastAdvanceMs = nowMs;
      this.#holdMs = this.opts.firstItemExtraMs;
      this.#resetHistory(nowMs);
      return { kind: "enter" };
    }
    const item = row.items[at.item];
    this.#pos = { asleep: false, level: this.#startLevel, row: 0, item: 0 };
    this.#rowPass = 0;
    this.#lastAdvanceMs = nowMs;
    this.#holdMs = this.opts.firstItemExtraMs;
    this.#resetHistory(nowMs);
    if (!item) return { kind: "back" };
    if (item.action.kind === "rest") this.sleep(nowMs);
    return item.action;
  }

  #resetHistory(nowMs: number): void {
    this.#heldAt = null;
    this.#history = [];
    this.#selectionEpochMs = nowMs;
    this.#stamp(nowMs);
  }

  #stamp(nowMs: number): void {
    this.#history.push({ ...this.#pos, tMs: nowMs });
    const cutoff = nowMs - 10_000;
    while (this.#history.length > 2 && (this.#history[1] as Stamp).tMs < cutoff) this.#history.shift();
  }
}
