import { EyeLab, EYE_LAB_CUES, isMeasurableCue } from "../core/eye-lab.ts";
import type { FaceBox, GateReason } from "../core/types.ts";
import type { MessageKey } from "../lang/index.ts";
import type { SignalSource } from "./source.ts";

export interface LabDeps {
  el<T extends HTMLElement>(id: string): T;
  t(key: MessageKey, params?: Record<string, string | number>): string;
  save(name: string, json: string): Promise<string | null>;
  signalReason(nowMs: number): GateReason;
  holdMs(): number;
  press(): void;
}

type CaptureSettings = Pick<MediaTrackSettings, "width" | "height" | "frameRate">;
const CHART_MS = 12_000;

/** Live single-face diagnostic with six intentional closures and intervening quiet periods. */
export class LabController {
  readonly #d: LabDeps;
  active = false;
  #source: SignalSource["kind"] = "sim";
  #camera: CaptureSettings | undefined;
  #run: EyeLab | null = null;
  #running = false;
  #saving = false;
  #generation = 0;
  #holdMs = 0;
  #origin = 0;
  #lastTick = 0;
  #lastDraw = 0;
  #lastClosed: boolean | null = null;
  #chart: Array<{ time: number; closed: boolean | null }> = [];
  #eyes: Array<{ tUs: number; sampleMs: number; arrivalMs: number; ear: number | null; closed: boolean | null; usable: boolean }> = [];
  #blinks: Array<{ tUs: number; detected: boolean; arrivalMs: number }> = [];
  #faces: Array<FaceBox & { arrivalMs: number }> = [];
  #validations: Array<{ atMs: number; code: number }> = [];
  #blinkCount = 0;
  #blinkOn = false;
  #status: MessageKey = "lab.intro";
  #savedPath = "";

  constructor(deps: LabDeps) { this.#d = deps; }

  bind(): void {
    this.#d.el("lab-start").onclick = () => this.#start();
    this.#d.el("lab-stop").onclick = () => this.#finish("lab.stopped");
    this.#d.el("lab-save").onclick = () => void this.#save();
  }

  enter(source: SignalSource["kind"]): void {
    this.active = true;
    this.#generation++;
    this.#source = source;
    this.#camera = undefined;
    this.#run = null;
    this.#running = false;
    this.#saving = false;
    this.#lastClosed = null;
    this.#chart = [];
    this.#blinkCount = 0;
    this.#blinkOn = false;
    this.#status = "lab.intro";
    this.#d.el("lab-capture-controls").hidden = source === "sim";
    this.relabel();
  }

  exit(): void {
    this.active = false;
    this.#generation++;
    this.#running = false;
    this.#saving = false;
    this.#run = null;
    this.#chart = [];
    this.#eyes = [];
    this.#blinks = [];
    this.#faces = [];
    this.#validations = [];
  }

  onStream(stream: MediaStream): void {
    const camera = stream.getVideoTracks()[0]?.getSettings();
    this.#camera = camera && { width: camera.width, height: camera.height, frameRate: camera.frameRate };
    this.relabel();
  }

  onValidation(code: number): void {
    if (this.#running) this.#validations.push({ atMs: performance.now(), code });
    if (this.#running && this.#d.signalReason(performance.now()) !== "ok") this.#run?.interrupt();
  }

  onBlink(tUs: number, detected: boolean, arrivalMs: number): void {
    if (!this.active) return;
    if (detected && !this.#blinkOn) this.#blinkCount++;
    this.#blinkOn = detected;
    if (this.#running) this.#blinks.push({ tUs, detected, arrivalMs });
  }

  onFace(box: FaceBox): void {
    if (this.#running) this.#faces.push({ ...box, arrivalMs: performance.now() });
    if (box.reset) this.#run?.interrupt();
  }

  onEyeOpenness(tUs: number, ear: number | null, closed: boolean | null, now: number, sampleMs: number): void {
    if (!this.active) return;
    const usable = this.#d.signalReason(now) === "ok" && now - sampleMs <= 400;
    this.#lastClosed = usable ? closed : null;
    this.#chart.push({ time: now, closed: this.#lastClosed });
    while (this.#chart[0] && this.#chart[0].time < now - CHART_MS) this.#chart.shift();
    if (!this.#running || !this.#run) return;
    this.#eyes.push({ tUs, sampleMs, arrivalMs: now, ear, closed, usable });
    if (this.#run.push(sampleMs, closed, usable)) this.#d.press();
  }

  #start(): void {
    const now = performance.now();
    if (!this.active || this.#running || this.#saving || this.#d.signalReason(now) !== "ok" || this.#lastClosed !== false) return;
    this.#generation++;
    this.#origin = now;
    this.#holdMs = this.#d.holdMs();
    this.#run = new EyeLab(now, this.#holdMs);
    this.#running = true;
    this.#lastTick = now;
    this.#eyes = [];
    this.#blinks = [];
    this.#faces = [];
    this.#validations = [];
    this.#blinkCount = 0;
    this.#status = "lab.running";
    this.relabel();
  }

  #finish(status: MessageKey): void {
    if (!this.#running) return;
    this.#running = false;
    this.#run?.interrupt();
    this.#status = status;
    this.relabel();
  }

  async #save(): Promise<void> {
    const run = this.#run;
    if (!run || this.#running || this.#saving) return;
    const generation = this.#generation;
    const name = `lab-eyes-${new Date().toISOString().replaceAll(":", "-")}.json`;
    const data = { version: 2, source: "eye-test-panel", signal: this.#source, camera: this.#camera,
      startedAt: new Date(performance.timeOrigin + this.#origin).toISOString(), holdMs: this.#holdMs,
      report: run.report, cues: run.cues, eyes: this.#eyes, blinks: this.#blinks, faces: this.#faces, validations: this.#validations };
    this.#saving = true;
    this.#d.el<HTMLButtonElement>("lab-save").disabled = true;
    const where = await this.#d.save(name, JSON.stringify(data)).catch(() => null);
    if (!this.active || generation !== this.#generation) return;
    this.#saving = false;
    this.#savedPath = where ?? "";
    this.#status = where ? "lab.saved" : "lab.saveFailed";
    this.relabel();
  }

  tick(now: number): void {
    if (!this.active) return;
    const reason = this.#d.signalReason(now);
    if (this.#running && this.#run) {
      if (now - this.#lastTick > 1000) this.#finish("lab.interrupted");
      else {
        if (reason !== "ok") this.#run.interrupt();
        this.#run.tick(now);
        if (this.#run.phase === "done") this.#finish("lab.done");
      }
    }
    this.#lastTick = now;
    this.#paintState(now, reason);
    if (now - this.#lastDraw >= 1000 / 15) {
      this.#lastDraw = now;
      this.#paintChart(now);
    }
  }

  relabel(): void {
    if (!this.active) return;
    const camera = this.#camera;
    const capture = this.#d.el("lab-capture-settings");
    capture.hidden = !camera?.width || !camera.height;
    if (camera?.width && camera.height) capture.textContent = this.#d.t(camera.frameRate ? "lab.captureSettings" : "lab.captureResolution", {
      width: camera.width, height: camera.height, fps: Math.round(camera.frameRate ?? 0),
    });
    this.#paintState(performance.now(), this.#d.signalReason(performance.now()));
    this.#paintResults();
  }

  #paintState(now: number, reason: GateReason): void {
    const ready = reason === "ok" && this.#lastClosed === false;
    const run = this.#run;
    const camera = this.#d.el("lab-camera-status");
    camera.dataset.state = reason === "ok" ? "ok" : "waiting";
    this.#setText("lab-camera-status", this.#d.t(reason === "ok" ? "lab.cameraOk" : `gate.${reason}`));
    this.#setText("lab-readiness", this.#d.t(this.#running ? reason === "ok" ? "lab.running" : "lab.signalInterrupted" : ready ? "lab.readyNow" : "lab.setup"));
    this.#d.el<HTMLButtonElement>("lab-start").disabled = this.#running || this.#saving || !ready;
    this.#d.el<HTMLButtonElement>("lab-stop").disabled = !this.#running;
    this.#d.el<HTMLButtonElement>("lab-save").disabled = this.#running || this.#saving || run === null;
    const phase = this.#running ? run?.phase : run?.phase === "done" ? "done" : "idle";
    this.#d.el("lab-overlay").dataset.phase = phase === "cue" ? "now" : phase ?? "idle";
    this.#setText("lab-big", this.#d.t(phase === "cue" ? "lab.closeEyes" : phase === "quiet" || phase === "rest" ? "lab.quiet" : phase === "done" ? "lab.done" : "lab.ready"));
    this.#setText("lab-sub", this.#d.t(phase === "cue" ? "lab.eyeHold" : "lab.eyeInstructions", { seconds: (this.#holdMs / 1000).toFixed(1) }));
    this.#setText("lab-count", run ? `${run.cueNumber} / ${EYE_LAB_CUES}` : "");
    this.#d.el("lab-progress-bar").style.width = `${this.#running ? (run?.fraction(now) ?? 0) * 100 : 0}%`;
    this.#setText("lab-status", this.#d.t(this.#status, { path: this.#savedPath }));
    this.#setText("lab-blink-count", this.#d.t("lab.blinks", { n: this.#blinkCount }));
    this.#d.el("lab-blink-dot").classList.toggle("on", this.#blinkOn);
    if (this.#running && now - this.#lastDraw >= 1000 / 15) this.#paintResults();
  }

  #setText(id: string, value: string): void {
    const el = this.#d.el(id);
    if (el.textContent !== value) el.textContent = value;
  }

  #paintResults(): void {
    const results = this.#d.el("lab-results");
    const summary = this.#d.el("lab-summary");
    const run = this.#run;
    summary.hidden = !run;
    if (!run) { results.replaceChildren(); return; }
    const r = run.report;
    const text = [this.#d.t("lab.eyeResults", { hits: r.hits, measurable: r.measurable, total: r.presented }),
      this.#d.t("lab.eyeQuiet", { n: r.quietPresses, seconds: (r.quietObservedMs / 1000).toFixed(1), extra: r.extraPresses }),
      ...(r.medianLatencyMs === null ? [] : [this.#d.t("lab.summaryTiming", { value: (r.medianLatencyMs / 1000).toFixed(2) })])].join(" · ");
    if (summary.textContent !== text) summary.textContent = text;
    const rows = run.cues.map((cue) => {
      const li = document.createElement("li");
      const pending = this.#running && run.phase === "cue" && cue.number === run.cueNumber;
      const status = pending ? "lab.res.wait" : !isMeasurableCue(cue) ? "lab.eyeUnmeasurable" : cue.presses.length ? "lab.eyeDetected" : "lab.eyeMissed";
      li.textContent = `${cue.number}. ${this.#d.t(status, { n: cue.presses.length })} · ${(cue.observedMs / 1000).toFixed(1)} s`;
      return li;
    });
    if (Array.from(results.children).map((el) => el.textContent).join("|") !== rows.map((el) => el.textContent).join("|")) results.replaceChildren(...rows);
  }

  #paintChart(now: number): void {
    const canvas = this.#d.el<HTMLCanvasElement>("lab-chart");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = "#6ee7d0";
    ctx.lineWidth = 3;
    ctx.beginPath();
    let connected = false;
    for (const point of this.#chart) {
      if (point.time < now - CHART_MS || point.closed === null) { connected = false; continue; }
      const x = width * (point.time - now + CHART_MS) / CHART_MS;
      const y = height * (point.closed ? 0.25 : 0.75);
      if (connected) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      connected = true;
    }
    ctx.stroke();
  }
}
