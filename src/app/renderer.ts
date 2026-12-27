import type { Effect } from "../core/composer.ts";
import { Engine, type ViewState } from "../core/engine.ts";
import { EyeClosureDetector } from "../core/eye-openness.ts";
import { EYE_HOLDS, parseEyeHold } from "../core/eye-switch.ts";
import type { LanguageCode } from "../core/language.ts";
import { ScreenLight, parseLightMode } from "../core/screen-light.ts";
import type { WriterState } from "./writer-camera.ts";
import { SDK_EYE_GATE, reasonFromValidationCode } from "../core/gate.ts";
import { LANGUAGE_CODES, LANGUAGE_NAMES, MESSAGES, PACKS, format, isLanguageCode, parseLanguageSetting, resolveLanguage, type MessageKey } from "../lang/index.ts";
import type { EyeFrameTime, GateReason } from "../core/types.ts";
import type { AppContext, Phase } from "./app-context.ts";
import { Autopilot } from "./autopilot.ts";
import { ConversationView } from "./conversation-view.ts";
import { $ } from "./dom.ts";
import { EyeSetup } from "./eye-setup.ts";
import { KeyboardView } from "./keyboard-view.ts";
import { SessionLog } from "./session-log.ts";
import { SPEEDS, SettingsPanel } from "./settings-panel.ts";
import { SignalPanel } from "./signal-panel.ts";
import { SpeechController } from "./speech-controller.ts";
import { VoicePicker } from "./voice-picker.ts";
import { WriterPreview } from "./writer-preview.ts";
import { browserBridge, DEFAULT_CONFIG, type BreathKeyBridge, type BreathKeyConfig } from "./bridge.ts";
import { FrameLoop } from "./frame-loop.ts";
import { LabController } from "./lab-view.ts";
import { SdkSource } from "./sdk-source.ts";
import { warmWriterWorker } from "./writer-worker-client.ts";
import { Sound } from "./sound.ts";
import { SimulatedSource, type SignalSource, type SourceStatus } from "./source.ts";

const STATUS_KEYS: Record<SourceStatus, MessageKey> = {
  starting: "status.starting",
  running: "status.running",
  "sim-running": "status.simRunning",
};

/** Owns the session: camera source, engine, languages and which view is shown. The views draw themselves. */
class App implements AppContext {
  readonly bridge: BreathKeyBridge;
  readonly desktop: boolean;
  readonly sound = new Sound();
  readonly autopilot = location.hash.includes("autopilot");
  cfg!: BreathKeyConfig;

  source: SignalSource | null = null;
  engine!: Engine;
  phase: Phase = "welcome";

  /** Last eye state from the camera, or null before the first blink frame. */
  #eyeClosed: boolean | null = null;
  /** Eye open / closed from the landmarks' lid gap, learned per person. */
  readonly #eyeDetector = new EyeClosureDetector();

  #seenPress = 0;
  #clockOffset: number | null = null;
  #light = new ScreenLight();
  /** The language the writer types in. The interface can use another one. */
  lang: LanguageCode = "en";
  /** The last text shown in the status pill / welcome message, kept as a function so a language change can redraw it. */
  #pillFn: () => string = () => "";
  #welcomeFn: (() => string) | null = null;
  #lab!: LabController;
  readonly #frames = new FrameLoop();
  #requestingCamera = false;
  #stopping = false;
  notice: MessageKey | null = null;
  #sourceProblem: string | null = null;
  writerState: WriterState | null = null;
  #stream: MediaStream | null = null;

  readonly #log = new SessionLog(this, this.#eyeDetector);
  readonly #signal = new SignalPanel(this);
  readonly #keyboard = new KeyboardView(this);
  readonly #conversation = new ConversationView(this);
  readonly #writerPreview = new WriterPreview(this);
  readonly #autopilot = new Autopilot(this);
  readonly #speech = new SpeechController(this);
  readonly #voices = new VoicePicker(this, (text) => this.#speech.speak(text));
  readonly #settings = new SettingsPanel(this, this.#light);
  readonly #setup = new EyeSetup(this, (now) => this.#completeEyes(now), () => this.#autopilot.closeEyes());

  constructor() {
    this.bridge = window.breathkey ?? browserBridge();
    this.desktop = window.breathkey !== undefined;
  }

  async init(): Promise<void> {
    this.cfg = await this.bridge.getConfig().catch(() => {
      this.notice = "notice.settingsLoad";
      return { ...DEFAULT_CONFIG, source: this.desktop ? "sdk" : "sim" };
    });
    this.#light.setMode(parseLightMode(this.cfg.screenLight));
    this.lang = resolveLanguage(parseLanguageSetting(this.cfg.language), navigator.languages);
    this.#newEngine();
    this.#lab = new LabController({
      el: $,
      t: (key, params) => this.t(key, params),
      save: (name, json) => this.bridge.saveRecording(name, json),
      signalReason: (now) => this.engine.signalReason(now),
      holdMs: () => EYE_HOLDS[parseEyeHold(this.cfg.eyeHold)],
      press: () => this.sound.press(),
    });
    this.#lab.bind();
    this.#bindLanguage();
    this.#bindWelcome();
    this.#bindRun();
    if (!this.desktop && "speechSynthesis" in window) speechSynthesis.addEventListener("voiceschanged", () => void this.#voices.refresh());
    this.#applyLanguage();
    this.#show("welcome");
    this.#setPill("idle", () => this.t("status.idle"));
    $("sim-help-eyes").hidden = true;
    if (this.autopilot) {
      $<HTMLInputElement>("consent").checked = true;
      this.#syncStart();
      void this.#start("sim");
    }
  }

  /** Where the session stands, for the terminal log. */
  get #where(): string {
    return this.phase === "calibrate" ? `setup ${this.#setup.step}` : this.phase;
  }

  /* ---------- engine & session ---------- */

  #newEngine(lab = false): void {
    const gate = this.source?.kind === "sdk" ? SDK_EYE_GATE : {};
    this.engine = new Engine({
      verifiedWriter: !lab && this.source?.kind === "sdk",
      eyes: { holdMs: EYE_HOLDS[parseEyeHold(this.cfg.eyeHold)] },
      scanner: SPEEDS[this.cfg.speed],
      language: PACKS[this.lang],
      gate,
    });
    this.engine.predictor.importLearned(this.cfg.learned[this.lang]);
    this.engine.subscribe((e) => this.#onEffect(e));
  }

  #onEffect(e: Effect): void {
    if (e.type === "speak") {
      const engine = this.engine;
      const reading = this.#speech.speak(e.text, e.lang ?? this.partnerLanguage, true, e.lang ?? this.lang);
      if (e.lang) return;
      // A failed reading keeps the draft open, so the same text can be tried again.
      void reading.then((read) => {
        if (read && this.engine === engine) engine.finishMessage(e.text, performance.now());
      });
      this.cfg.learned = { ...this.cfg.learned, [this.lang]: this.engine.predictor.exportLearned() };
      void this.persist({ learned: this.cfg.learned });
    }
  }

  showNotice(key: MessageKey | null): void {
    this.notice = key;
    const notice = $("app-notice");
    notice.hidden = key === null;
    notice.textContent = key ? this.t(key) : "";
  }

  async persist(patch: Partial<BreathKeyConfig>): Promise<void> {
    try {
      await this.bridge.saveConfig(patch);
      if (this.notice === "notice.settingsSave") this.showNotice(null);
    } catch {
      this.showNotice("notice.settingsSave");
    }
  }

  /* ---------- language ---------- */

  t(key: MessageKey, params?: Record<string, string | number>): string {
    return format(MESSAGES[this.#interfaceLanguage][key], params);
  }

  /** Buttons and status texts. They follow the writer until someone picks a screen language. */
  get #interfaceLanguage(): LanguageCode {
    return isLanguageCode(this.cfg.interfaceLanguage) ? this.cfg.interfaceLanguage : this.lang;
  }

  #bindLanguage(): void {
    const bind = (id: string, change: (lang: LanguageCode) => void) => {
      const select = $<HTMLSelectElement>(id);
      select.replaceChildren(...LANGUAGE_CODES.map((code) => new Option(LANGUAGE_NAMES[code], code)));
      select.onchange = () => {
        if (isLanguageCode(select.value)) change(select.value);
      };
    };
    bind("lang", (lang) => {
      this.cfg.interfaceLanguage = lang;
      void this.persist({ interfaceLanguage: lang });
      this.#applyLanguage();
    });
    bind("writer-language-w", (lang) => this.#setLanguage(lang));
  }

  /** Change the language of the keyboard and the writer's texts. Calibration is kept. */
  #setLanguage(lang: LanguageCode): void {
    if (lang === this.lang) return;
    // Keep what was learned in the language being left.
    this.cfg.learned = { ...this.cfg.learned, [this.lang]: this.engine.predictor.exportLearned() };
    this.lang = lang;
    this.cfg.language = lang;
    void this.persist({ language: lang, learned: this.cfg.learned });
    this.engine.setLanguage(PACKS[lang], performance.now());
    this.engine.predictor.importLearned(this.cfg.learned[lang]);
    this.#keyboard.invalidate();
    this.#applyLanguage();
  }

  /** Write every translatable text of the page in the current languages. */
  #applyLanguage(): void {
    const lang = this.#interfaceLanguage;
    document.documentElement.lang = lang;
    for (const id of ["keyboard", "message-text", "conversation-prompt", "conversation-answer"]) $(id).lang = this.lang;
    document.title = this.t("app.title");
    $<HTMLSelectElement>("lang").value = lang;
    $<HTMLSelectElement>("writer-language-w").value = this.lang;
    $<HTMLSelectElement>("lang").setAttribute("aria-label", this.t("lang.label"));
    this.#conversation.relabel();
    this.#conversation.invalidate();
    document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
      el.textContent = this.t(el.dataset.i18n as MessageKey);
    });
    document.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => {
      el.setAttribute("aria-label", this.t(el.dataset.i18nAria as MessageKey));
    });
    this.#voices.relabel();
    const keyInput = $<HTMLInputElement>("api-key");
    keyInput.placeholder = this.t(this.cfg.apiKey ? "welcome.keySaved" : "welcome.keyPlaceholder");
    this.#syncStart();
    this.#lab.relabel();
    this.#setPill(($("gate-pill").dataset.state as "idle" | "ok" | "warn") ?? "idle", this.#pillFn);
    if (this.#welcomeFn) $("welcome-error").textContent = this.#welcomeFn();
    this.showNotice(this.notice);
    this.#speech.relabel();
  }

  /** @param lab open the test panel instead of the calibration and keyboard */
  async #start(mode: "sdk" | "sim", lab = false): Promise<void> {
    if (this.source || this.#requestingCamera || this.#stopping) return;
    this.sound.unlock();
    this.sound.enabled = this.cfg.soundFeedback;
    if (!lab) void this.bridge.warmSpeech(this.lang, this.partnerLanguage, this.cfg.voiceGender).catch(() => undefined);
    const err = $("welcome-error");
    err.hidden = true;
    this.#welcomeFn = null;
    this.#sourceProblem = null;
    if (mode === "sdk") {
      if (!$<HTMLInputElement>("consent").checked) return;
      const key = $<HTMLInputElement>("api-key").value.trim() || this.cfg.apiKey;
      if (!key) return this.#welcomeError(() => this.t("welcome.err.noKey"));
      if (!lab) warmWriterWorker();
      this.#requestingCamera = true;
      this.#syncStart();
      try {
        if (key !== this.cfg.apiKey) {
          this.cfg.apiKey = key;
          await this.persist({ apiKey: key });
        }
        if (!(await this.bridge.requestCamera())) {
          return this.#welcomeError(() => this.t("welcome.err.cameraDenied"));
        }
        if (!$<HTMLInputElement>("consent").checked) {
          await this.bridge.releaseCamera();
          return;
        }
        const selectWriter = !lab;
        this.writerState = selectWriter ? "loading" : null;
        this.source = new SdkSource(key, { face: lab, selectWriter, resolution: this.cfg.cameraResolution });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return this.#welcomeError(() => this.t("welcome.err.startFailed", { message: detail }));
      } finally {
        this.#requestingCamera = false;
        this.#syncStart();
      }
    } else {
      this.source = new SimulatedSource();
    }
    const source = this.source;
    try {
      this.#clockOffset = null;
      this.#newEngine(lab);
      this.#resetCalibration();
      $("sim-badge").hidden = mode !== "sim";
      if (lab) {
        this.#show("lab");
        this.#lab.enter(mode);
        $("lab-novideo").hidden = mode !== "sim";
      } else this.#show("calibrate");
      if (!lab && mode === "sim" && location.hash.includes("skipcal")) {
        setTimeout(() => {
          if (this.source === source && this.phase === "calibrate" && this.engine.signalReason(performance.now()) === "ok") {
            this.#completeEyes(performance.now());
          }
        }, 2600);
      }
      // a new camera session: the open-eye level is learned again
      this.#eyeDetector.reset();
      this.#frames.start((now) => this.#frame(now), (error) => {
        console.error("[BreathKey] A session update failed.", error);
        void this.#stop().then(() => this.#welcomeError(() => this.t("welcome.err.sessionEnded")));
      });
      await source.start({
        writerState: (state) => {
          if (this.source !== source) return;
          const previous = this.writerState;
          this.writerState = state;
          this.engine.setWriterMatch(state === "loading" || state === "choose" || state === "checking" ? "missing" : state, performance.now());
          if (previous === "choose" && state === "checking") this.#writerPreview.clear();
          if (previous === "matched" && state !== "matched") this.#eyeDetector.interrupt();
          if (previous !== state) console.info(`[BreathKey] writer state: ${state}`);
        },
        writerPreview: (frame, faces) => {
          if (this.source === source && this.writerState === "choose") this.#writerPreview.draw(frame, faces);
        },
        validation: (code) => {
          if (this.source !== source) return;
          const now = performance.now();
          this.engine.setValidation(code, now);
          this.#log.codes(code, now, this.#where);
          if (code === 0) this.#sourceProblem = null;
          const reason = reasonFromValidationCode(code);
          if (reason === "no-face" || reason === "multiple-faces") this.#onSubjectInterrupted(now);
          this.#lab.onValidation(code);
        },
        subjectInterrupted: () => {
          if (this.source === source) this.#onSubjectInterrupted(performance.now());
        },
        blink: (tUs, detected) => {
          if (this.source !== source) return;
          const now = performance.now();
          // place the frame on the page clock the same way trace samples are placed
          const t = this.#toPageMs(tUs, now);
          // The SDK's blink metric only marks the blink event: shown in the test panel, never a key press.
          if (this.phase === "lab") this.#lab.onBlink(tUs, detected, t);
        },
        eyeOpenness: (tUs, ear, frameTime) => {
          if (this.source !== source) return;
          const now = performance.now();
          const t = frameTime?.sampleMs ?? this.#toPageMs(tUs, now);
          const closed = this.#eyeDetector.push(t, ear);
          if (this.#eyeDetector.share !== null) this.#signal.measured(now);
          if (closed !== null) this.#onEyes(closed, now, t, frameTime);
          else if (ear === null) this.engine.interruptEyeInput(now);
          if (this.phase === "lab") this.#lab.onEyeOpenness(tUs, ear, closed, now, t);
        },
        face: (box) => {
          if (this.source !== source) return;
          const now = performance.now();
          // another face (or the same one found again): its open-eye level must be learned anew
          if (box.reset) {
            if (this.writerState) this.#eyeDetector.interrupt();
            else this.#eyeDetector.reset();
          }
          if (this.phase === "lab") this.#lab.onFace(box);
          else this.engine.pushFace(box, now, this.#toPageMs(box.tUs, now));
        },
        status: (status) => {
          if (this.source === source) this.#setPill("idle", () => this.t(STATUS_KEYS[status]));
        },
        error: (message, retryable) => {
          if (this.source === source) this.#onSourceError(message, retryable);
        },
        stream: (stream) => {
          if (this.source === source) this.#attachStream(stream);
        },
      });
    } catch (e) {
      if (this.source !== source) return;
      await this.#stop();
      const detail = e instanceof Error ? e.message : String(e);
      this.#welcomeError(() => this.t("welcome.err.startFailed", { message: detail }));
    }
  }

  async #stop(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    const source = this.source;
    this.source = null;
    this.#frames.stop();
    this.#speech.cancel();
    // Browser media belongs to its source. Even if view teardown fails, release the
    // renderer's session, the main process's permission grant and any active speech.
    const cleanup = Promise.allSettled([
      Promise.resolve().then(() => source?.stop()),
      Promise.resolve().then(() => this.bridge.releaseCamera()),
      Promise.resolve().then(() => this.bridge.stopSpeaking()),
    ]);
    try {
      this.writerState = null;
      this.#writerPreview.clear();
      this.#speech.setState(null);
      this.#lab.exit();
      this.#stream = null;
      this.#syncPreviews();
    } catch (error) {
      console.error("[BreathKey] A session view could not be cleared.", error);
    }
    $("sim-badge").hidden = true;
    this.#show("welcome");
    this.#syncStart();
    const results = await cleanup;
    for (const result of results) {
      if (result.status === "rejected") console.error("[BreathKey] Session cleanup failed.", result.reason);
    }
    this.#stopping = false;
    this.#setPill("idle", () => this.t("status.cameraOff"));
    this.#syncStart();
  }

  #onSubjectInterrupted(now: number): void {
    this.engine.interruptSubject(now);
    if (this.phase !== "calibrate" || this.#setup.step === "comfort") return;
    if (this.#setup.step === "eyes" && this.writerState !== null) {
      // The reference still belongs to the selected writer. Discard the unfinished closure only.
      this.#setup.interrupt();
      this.#eyeClosed = null;
      return;
    }
    this.#resetCalibration();
  }

  #onSourceError(message: string, retryable: boolean): void {
    this.#sourceProblem = message;
    this.engine.setValidation(-1, performance.now());
    this.#setPill("warn", () => message);
    this.sound.warn();
    if (!retryable) {
      void this.#stop().then(() => this.#welcomeError(() => message));
    }
  }

  #attachStream(stream: MediaStream): void {
    if (this.phase === "lab") this.#lab.onStream(stream);
    this.#stream = stream;
    this.#syncPreviews();
  }

  /** Only the preview of the current view plays: every playing copy of the camera image costs computing time. */
  #syncPreviews(): void {
    for (const [id, phase] of [["preview-cal", "calibrate"], ["preview-run", "run"], ["lab-video", "lab"]] as const) {
      const v = $<HTMLVideoElement>(id);
      const stream = this.phase === phase ? this.#stream : null;
      if (v.srcObject === stream) continue;
      v.srcObject = stream;
      if (stream) void v.play().catch(() => undefined);
    }
  }

  /* ---------- trace in ---------- */

  /** Samples arrive in bursts: place each on the local clock by its own capture time. */
  #toPageMs(tUs: number, now: number): number {
    const raw = tUs / 1000;
    this.#clockOffset = this.#clockOffset === null ? now - raw : Math.min(this.#clockOffset, now - raw);
    return raw + this.#clockOffset;
  }

  /* ---------- eyes in ---------- */

  #onEyes(closed: boolean, now: number, sampleMs: number, frameTime?: EyeFrameTime): void {
    this.#log.eyes(closed, this.#eyeClosed === true, now, sampleMs, this.#where);
    this.#eyeClosed = closed;
    this.engine.pushEyes(closed, now, sampleMs, frameTime);
    if (this.phase === "calibrate" && this.#setup.push(closed, now, sampleMs)) this.#press(now);
  }

  #press(now: number): void {
    this.#signal.press(now);
    this.sound.press();
    if (this.phase === "run") console.info("[BreathKey] keyboard press");
  }

  /* ---------- calibration state machine ---------- */

  #resetCalibration(): void {
    this.#signal.reset();
    this.#eyeClosed = null;
    this.#log.reset();
    this.#setup.reset();
    this.phase = "calibrate";
  }

  /** @returns false while the patient lock could not be formed yet */
  #completeEyes(now: number): boolean {
    const lock = this.engine.applyEyeCheck(now);
    if (!lock.ok && (this.source?.kind === "sdk" || lock.reason !== "no-faces")) return false;
    if (!lock.ok) console.warn("The camera delivered no face landmarks: the keyboard runs without a patient lock.");
    this.engine.setScanner(SPEEDS[this.cfg.speed]);
    this.phase = "run";
    this.#keyboard.invalidate();
    this.#show("run");
    console.info("[BreathKey] eye keyboard ready");
    this.sound.done();
    return true;
  }

  /* ---------- run view ---------- */

  #bindRun(): void {
    this.#settings.bind();
    $("btn-pause-input").onclick = () => {
      if (this.phase === "run") this.engine.pausePatient(performance.now());
    };
    $("btn-resume-input").onclick = () => {
      if (this.phase === "run" && this.engine.resumePatient(performance.now()) && this.cfg.soundFeedback) this.sound.done();
    };
    $("btn-recal").onclick = () => {
      this.engine.beginRecalibration(performance.now());
      this.#resetCalibration();
      this.#show("calibrate");
    };
    $("btn-forget").onclick = () => {
      this.engine.predictor.forgetLearned();
      this.cfg.learned = { ...this.cfg.learned, [this.lang]: {} };
      void this.persist({ learned: this.cfg.learned });
      this.#keyboard.invalidate();
    };
    this.#voices.bind();
    this.#conversation.bind();
    $("btn-stop").onclick = () => void this.#stop();
    $("btn-cal-retry").onclick = () => {
      if (!this.#setup.retry(performance.now())) this.#resetCalibration();
    };
    window.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.repeat || !this.source || (e.target instanceof HTMLElement && e.target.closest("input, select, textarea, [contenteditable=true]"))) return;
      if (e.code === "KeyB" && this.source?.setEyesClosed) this.source.setEyesClosed(true);
      if (e.code === "KeyN" && this.source?.setSomeoneElse) this.source.setSomeoneElse(true);
    });
    // the eyes open when B is released, wherever the focus went meanwhile
    window.addEventListener("keyup", (e) => {
      if (e.code === "KeyB") this.source?.setEyesClosed?.(false);
      if (e.code === "KeyN") this.source?.setSomeoneElse?.(false);
    });
    window.addEventListener("blur", () => {
      this.source?.setEyesClosed?.(false);
      this.source?.setSomeoneElse?.(false);
    });
  }

  get partnerLanguage(): LanguageCode {
    return isLanguageCode(this.cfg.partnerLanguage) ? this.cfg.partnerLanguage : this.lang;
  }

  #runTick(now: number, view: ViewState): void {
    const message = $("message-text");
    this.#speech.prepareDraft(view.text, view.spoken || (view.scan.level === "item" && view.scan.rows[view.scan.row]?.id === "ctl"));
    this.#speech.showTranslation();
    if (message.textContent !== view.text) message.textContent = view.text;
    message.parentElement?.classList.toggle("has-text", view.text.length > 0);
    message.parentElement?.classList.toggle("spoken", view.spoken);
    message.parentElement?.toggleAttribute("hidden", view.conversation?.reply === null && view.text.length === 0);
    $("asleep").hidden = !view.scan.asleep;
    $("sim-help-eyes").hidden = this.source?.kind !== "sim";
    $("preview-run").hidden = !this.cfg.showPreview || !$<HTMLVideoElement>("preview-run").srcObject;

    $("run-session").hidden = !this.engine.patientLocked;
    this.#conversation.show(view.conversation);
    const help = $("run-session-help");
    help.hidden = !view.resumePending;
    if (view.resumePending) {
      const message = this.t(this.writerState ? "writer.resumeHelp" : "run.session.help");
      if (help.textContent !== message) help.textContent = message;
    }
    $("btn-pause-input").hidden = view.resumePending;
    const resume = $<HTMLButtonElement>("btn-resume-input");
    resume.hidden = !view.resumePending;
    resume.disabled = !view.canResume;

    this.#keyboard.render(view, now);
    const { level, row, item } = view.scan;
    const status = $("selection-status");
    const activeRow = view.scan.rows[row];
    const heldLabel = level === "row" ? activeRow?.label : activeRow?.items[item]?.label;
    const press = view.lastPress;
    let feedback = "";
    if (view.eyes.holding && heldLabel) feedback = this.t("scan.holding", { target: heldLabel });
    else if (view.eyes.rejectedAtMs !== null && now - view.eyes.rejectedAtMs < 3500) feedback = this.t("scan.retry");
    else if (press?.label && now - press.atMs < 3000) {
      feedback = press.kind === "enter" ? this.t("scan.entered") : this.t("scan.selected", { target: press.label });
    }
    if (status.textContent !== feedback) status.textContent = feedback;
    if (view.lastPress && view.lastPress.atMs !== this.#seenPress) {
      this.#seenPress = view.lastPress.atMs;
      if (view.lastPress.kind) console.info(`[BreathKey] action: ${view.lastPress.kind}`);
      this.#press(now);
      const msg = $("message-text").parentElement;
      msg?.animate([{ borderColor: "rgba(255,184,107,0.9)" }, { borderColor: "rgba(255,255,255,0.09)" }], { duration: 600 });
    }
    if (this.autopilot && view.conversation?.reply !== null) this.#autopilot.run(now, view);
  }

  /* ---------- welcome ---------- */

  #bindWelcome(): void {
    const consent = $<HTMLInputElement>("consent");
    const keyRow = $("key-row");
    const keyInput = $<HTMLInputElement>("api-key");
    keyRow.hidden = !this.desktop || this.cfg.source === "sim";
    $("camera-resolution-row").hidden = keyRow.hidden;
    const resolution = $<HTMLSelectElement>("camera-resolution");
    resolution.value = this.cfg.cameraResolution;
    resolution.onchange = () => {
      const cameraResolution = resolution.value === "720p" ? "720p" : "1080p";
      this.cfg.cameraResolution = cameraResolution;
      void this.persist({ cameraResolution });
    };
    consent.onchange = () => this.#syncStart();
    keyInput.oninput = () => this.#syncStart();
    const warmCamera = () => {
      if (this.desktop && $<HTMLInputElement>("consent").checked) warmWriterWorker();
    };
    $("btn-camera").onpointerenter = warmCamera;
    $("btn-camera").onfocus = warmCamera;
    $("consent").addEventListener("change", warmCamera);
    $("btn-camera").onclick = () => void this.#start("sdk");
    $("btn-sim").onclick = () => void this.#start("sim");
    // the test panel uses the real camera in the desktop app, and the simulator elsewhere
    $("btn-lab").onclick = () => void this.#start(this.desktop && this.cfg.source !== "sim" ? "sdk" : "sim", true);
    $("btn-erase").onclick = async () => {
      try {
        await this.bridge.eraseLocalData();
        this.cfg = await this.bridge.getConfig();
        this.#newEngine();
        this.#settings.sync();
        resolution.value = this.cfg.cameraResolution;
        keyInput.value = "";
        this.#applyLanguage();
        this.#welcomeError(() => this.t("welcome.erased"), false);
      } catch {
        this.showNotice("notice.settingsErase");
      }
    };
    this.#syncStart();
  }

  #syncStart(): void {
    const consent = $<HTMLInputElement>("consent").checked;
    const hasKey = $<HTMLInputElement>("api-key").value.trim() !== "" || this.cfg.apiKey !== "";
    const busy = this.#stopping || this.#requestingCamera;
    $<HTMLSelectElement>("camera-resolution").disabled = busy;
    $<HTMLButtonElement>("btn-sim").disabled = busy;
    $<HTMLButtonElement>("btn-camera").disabled = busy || !(consent && this.desktop && hasKey);
    $<HTMLButtonElement>("btn-camera").title = this.desktop ? "" : this.t("welcome.cameraNeedsDesktop");
    const realCamera = this.desktop && this.cfg.source !== "sim";
    $<HTMLButtonElement>("btn-lab").disabled = busy || (realCamera && !(consent && hasKey));
  }

  #welcomeError(msg: () => string, isError = true): void {
    const el = $("welcome-error");
    this.#welcomeFn = msg;
    el.hidden = false;
    el.textContent = msg();
    el.style.color = isError ? "" : "var(--muted)";
  }

  /* ---------- chrome ---------- */

  #show(phase: Phase): void {
    this.phase = phase;
    $("app").dataset.phase = phase;
    $("view-welcome").hidden = phase !== "welcome";
    $("view-calibrate").hidden = phase !== "calibrate";
    $("view-run").hidden = phase !== "run";
    $("view-lab").hidden = phase !== "lab";
    $("btn-stop").hidden = phase === "welcome";
    this.#syncPreviews();
    if (phase === "welcome") {
      // A new session starts from the room's real light, not from what the last one learned.
      this.#light.reset();
      document.body.dataset.light = "off";
    }
  }

  #setPill(state: "idle" | "ok" | "warn", text: () => string): void {
    const pill = $("gate-pill");
    this.#pillFn = text;
    const value = text();
    if (pill.dataset.state !== state) pill.dataset.state = state;
    if ($("gate-text").textContent !== value) $("gate-text").textContent = value;
  }

  #frame(now: number): void {
    if (this.phase === "welcome") return;

    this.engine.tick(now);
    const view = this.engine.view(now);
    const reason: GateReason = this.phase === "calibrate" || this.phase === "lab" ? this.engine.signalReason(now) : view.gate.reason;
    const identity = this.writerState;
    const okKey = identity === "matched" ? "writer.matched" :
      this.phase === "run" && view.patient === "patient" ? "status.patientLocked" : "status.cameraReady";
    const enrolling = identity === "loading" || identity === "choose";
    const writerHint = identity && identity !== "matched" ? `writer.${identity}` as const : null;
    this.#setPill(reason === "ok" && !writerHint ? "ok" : "warn", () =>
      this.#sourceProblem ?? this.t(this.#speech.speaking && this.phase === "run" ? "gate.speaking" :
        writerHint ?? (reason === "ok" ? okKey : `gate.${reason}`)));
    // The simulator has no camera, so it never reports a dark room; only a real source drives auto mode.
    const light = this.#light.update(this.source?.kind === "sim" ? "ok" : reason, now);
    if (document.body.dataset.light !== light) document.body.dataset.light = light;

    if (this.phase === "lab") {
      this.#lab.tick(now);
      return;
    }
    if (this.phase === "calibrate") {
      $("writer-enroll").hidden = !enrolling;
      $("cal-stage").hidden = enrolling;
      $("stepper").hidden = enrolling;
      if (enrolling) {
        $("writer-enroll-status").textContent = this.t(identity === "loading" ? "writer.loading" :
          $("writer-faces").childElementCount ? "writer.choose" : "writer.noFaces");
        return;
      }
      const pv = $<HTMLVideoElement>("preview-cal");
      pv.hidden = !this.cfg.showPreview || !pv.srcObject;
      this.#setup.tick(now, this.#eyeClosed);
    }
    else this.#runTick(now, view);

    this.#signal.draw(now, {
      progress: this.phase === "run" ? view.eyes.progress : this.#setup.progress,
      open: reason === "ok", share: this.#eyeDetector.share, closed: this.#eyeClosed,
    });
  }
}

const app = new App();
void app.init().catch((error: unknown) => {
  console.error("BreathKey could not initialize the interface.", error);
  const el = document.getElementById("welcome-error");
  if (el) {
    el.hidden = false;
    el.textContent = "BreathKey could not start. Reopen the app to try again.";
  }
});
if (location.hash.includes("debug")) (window as unknown as { __bk: App }).__bk = app;
