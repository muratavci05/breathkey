import { Composer, type Effect, type ItemAction } from "./composer.ts";
import { en } from "../lang/en.ts";
import { QUESTIONS, type AnswerIndex, type QuestionId } from "../lang/questions.ts";
import { EyeSwitch, type EyeSwitchOptions } from "./eye-switch.ts";
import { SafetyGate, type GateOptions } from "./gate.ts";
import { PatientLock, VerifiedWriter, type LockResult, type PatientLockOptions, type PatientState } from "./patient-lock.ts";
import type { LanguageCode, LanguagePack } from "./language.ts";
import { buildRows } from "./layout.ts";
import { Predictor } from "./predictor.ts";
import { Scanner, type ScanItem, type ScanPosition, type ScannerOptions } from "./scanner.ts";
import type { WriterObservation } from "./writer-match.ts";
import type { EyeFrameTime, FaceBox, GateReason } from "./types.ts";

/**
 * Camera warnings about framing (face not centred, too close, too far, too high, too low, chest not
 * visible, face not turned straight at the camera). They concern the SDK's chest-based breathing
 * measurement, which this application does not use.
 * The eyes are still seen with them: in a real test the face was tracked at 23 blinks a minute while
 * "face too high" was reported, against 20 when OK. "Not forward" (17) comes whenever the person looks
 * at the screen below the camera; it flickered 35 times in 3 s in a real setup and kept stopping it.
 */
const EYE_IGNORED_CODES: ReadonlySet<number> = new Set([3, 4, 7, 13, 14, 15, 16, 17]);
const MULTIPLE_FACES = 2;

export interface EngineOptions {
  eyes?: Partial<EyeSwitchOptions>;
  /** Eye input: track continuity of the face learned during setup. */
  patientLock?: Partial<PatientLockOptions>;
  requirePatientLock?: boolean;
  /** The source sends eye samples only from the face matched to a selected writer. */
  verifiedWriter?: boolean;
  scanner?: Partial<ScannerOptions>;
  /** Safety gate timing for live camera frames. */
  gate?: Partial<GateOptions>;
  /** Writing language: keyboard letters, word list, case rules. English when omitted. */
  language?: LanguagePack;
  predictor?: Predictor;
}

export interface ViewRow {
  id: string;
  label: string;
  items: { id: string; label: string; kind: ItemAction["kind"] }[];
}

export interface Conversation {
  id: QuestionId;
  partnerLanguage: LanguageCode;
  reply: AnswerIndex | null;
}

export interface ViewState {
  gate: { open: boolean; reason: GateReason };
  calibrated: boolean;
  text: string;
  /** The text was read aloud; the next letter starts a new message. */
  spoken: boolean;
  scan: ScanPosition & { rows: ViewRow[] };
  /** Wall-clock time and strength of the last recognised press, for UI feedback. */
  lastPress: { atMs: number; strength: number; kind?: ItemAction["kind"]; label?: string } | null;
  /** Eye switch: 0 → 1 while a closure builds up towards a press. */
  eyes: { closed: boolean; progress: number; holding: boolean; rejectedAtMs: number | null };
  /** State of the writer's face track. */
  patient: PatientState;
  resumePending: boolean;
  canResume: boolean;
  conversation: Readonly<Conversation> | null;
}

export type EngineListener = (effect: Effect) => void;

/**
 * Orchestrates the whole input pipeline with injected time (no timers inside):
 * eye samples → safety gate → eye switch → timestamp-aware scanner → composer.
 */
export class Engine {
  readonly #gate: SafetyGate;
  readonly #eyes: EyeSwitch;
  readonly #lock: PatientLock;
  readonly #identity: VerifiedWriter | null;
  readonly #requirePatientLock: boolean;
  readonly #scanner: Scanner;
  #pack: LanguagePack;
  #predictor: Predictor;
  #composer: Composer;
  readonly #listeners = new Set<EngineListener>();
  #calibrated: boolean;
  #subjectInterrupted = false;
  #speaking = false;
  #lastPress: ViewState["lastPress"] = null;
  #lastOpenEarliest: number | null = null;
  #lastEyeArrival = -Infinity;
  #lastEyeSampleMs = -Infinity;
  #eyeRejectedAt: number | null = null;
  #suggestKey = "\u0000";
  #multipleFaces = false;
  #conversation: Conversation | null = null;

  constructor(opts: EngineOptions = {}) {
    this.#gate = new SafetyGate(opts.gate);
    this.#eyes = new EyeSwitch(opts.eyes);
    this.#lock = new PatientLock(opts.patientLock);
    this.#identity = opts.verifiedWriter ? new VerifiedWriter() : null;
    this.#requirePatientLock = opts.requirePatientLock === true;
    this.#scanner = new Scanner(opts.scanner);
    this.#pack = opts.language ?? en;
    this.#predictor = opts.predictor ?? Predictor.forLanguage(this.#pack);
    this.#composer = new Composer(this.#predictor, this.#pack);
    this.#calibrated = false;
    this.#refreshRows(0);
    this.#scanner.start(0);
  }

  subscribe(fn: EngineListener): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #emit(effects: Effect[]): void {
    for (const e of effects) for (const fn of this.#listeners) fn(e);
  }

  /** Apply eye calibration when the writer's face track is ready. */
  applyEyeCheck(nowMs: number): LockResult {
    const identity = this.#identity?.state(nowMs);
    const lock: LockResult = this.#identity
      ? (identity === "patient" || identity === "rejoin" ? { ok: true } : { ok: false, reason: "too-few" })
      : this.#lock.lock();
    if (!lock.ok && (this.#requirePatientLock || lock.reason !== "no-faces")) return lock;
    this.#identity?.confirm();
    this.interruptEyeInput(nowMs);
    this.#calibrated = true;
    this.#subjectInterrupted = false;
    this.#scanner.start(nowMs, this.#conversation?.reply === null ? "item" : "row");
    this.#emit([{ type: "changed" }]);
    return lock;
  }

  /** Did setup establish a reference face track? */
  get patientLocked(): boolean {
    return this.#identity ? this.#calibrated : this.#lock.locked;
  }

  setEyeHold(holdMs: number): void {
    this.#eyes.configure({ holdMs });
  }

  /** Keep the message while calibrating the currently visible person again. */
  beginRecalibration(nowMs: number): void {
    this.#calibrated = false;
    this.#lastPress = null;
    this.#syncGate(nowMs);
  }

  /** A different person must not inherit the previous person's calibrated switch. */
  interruptSubject(nowMs: number): void {
    if (this.#identity) {
      this.interruptEyeInput(nowMs);
      return;
    }
    if (!this.#calibrated || this.#subjectInterrupted) return;
    // The lock handles continuity of the face boxes separately from framing warnings.
    if (this.#lock.locked) return;
    this.#subjectInterrupted = true;
    this.#syncGate(nowMs);
  }

  setScanner(patch: Partial<ScannerOptions>): void {
    this.#scanner.configure(patch);
  }

  get predictor(): Predictor {
    return this.#predictor;
  }

  get language(): LanguagePack {
    return this.#pack;
  }

  /**
   * Switch the writing language without touching calibration or the gate. The text already
   * written is kept; the keyboard, the word list and the case rules change. The caller loads
   * the new language's learned words into `predictor` afterwards.
   */
  setLanguage(pack: LanguagePack, nowMs: number): void {
    if (pack.code === this.#pack.code) return;
    const { text, spoken } = this.#composer;
    this.#pack = pack;
    this.#predictor = Predictor.forLanguage(pack);
    this.#composer = new Composer(this.#predictor, pack, text);
    if (spoken) this.#composer.markSpoken(text);
    this.#suggestKey = "\u0000";
    if (this.#conversation?.reply === null) this.#scanQuestion(nowMs, this.#conversation.id);
    else this.#refreshRows(nowMs);
    this.#emit([{ type: "changed" }]);
  }

  /** The message was read aloud successfully: keep it visible, but let the next letter start a new one. */
  finishMessage(text: string, nowMs: number): void {
    this.#composer.markSpoken(text);
    if (this.#conversation?.reply !== null) this.#refreshRows(nowMs);
    this.#emit([{ type: "changed" }]);
  }

  askQuestion(id: QuestionId, partnerLanguage: LanguageCode, nowMs: number): boolean {
    if (!this.#calibrated || this.#conversation?.reply === null) return false;
    this.#conversation = { id, partnerLanguage, reply: null };
    this.#scanQuestion(nowMs, id);
    this.#emit([{ type: "changed" }]);
    return true;
  }

  closeQuestion(nowMs: number): void {
    if (!this.#conversation) return;
    const pending = this.#conversation.reply === null;
    this.#conversation = null;
    if (pending) this.#returnToKeyboard(nowMs);
    this.#emit([{ type: "changed" }]);
  }

  #scanQuestion(nowMs: number, id: QuestionId): void {
    const { prompt, answers } = QUESTIONS[id][this.#pack.code];
    const items: ScanItem[] = answers.map((label, index) => ({
      id: `reply-${index}`, label, action: { kind: "reply", index: index as AnswerIndex },
    }));
    items.push({ id: "dismiss-question", label: this.#pack.keys.questionDismiss, action: { kind: "dismiss-question" } });
    this.#scanner.setRows([{ id: "question", label: prompt, items }], nowMs);
    this.#scanner.start(nowMs, "item");
    this.#eyes.reset();
    this.#syncGate(nowMs);
  }

  #returnToKeyboard(nowMs: number): void {
    this.#suggestKey = "\u0000";
    this.#refreshRows(nowMs);
    this.#scanner.start(nowMs);
    this.#eyes.reset();
  }

  /** Apply camera validation; short framing warnings specific to respiration are irrelevant to eye input. */
  setValidation(code: number, nowMs?: number): void {
    if (nowMs !== undefined) this.#checkSubjectContinuity(nowMs);
    this.#multipleFaces = code === MULTIPLE_FACES;
    if (EYE_IGNORED_CODES.has(code) || (code === MULTIPLE_FACES && this.#lock.locked)) code = 0;
    this.#gate.onValidation(code, nowMs);
    if (nowMs !== undefined) this.#syncGate(nowMs);
  }

  setWriterMatch(observation: WriterObservation, nowMs: number): void {
    this.#identity?.update(observation, nowMs);
    this.#syncGate(nowMs);
  }

  /** Eye input only: start learning the patient's face box (setup, only the patient in view). */
  beginPatientLock(): void {
    this.#lock.clear();
  }

  /** How many face boxes have been learned for the lock so far. */
  get patientBoxes(): number {
    return this.#lock.learned;
  }

  /**
   * The face box of the face the SDK follows.
   * @param nowMs arrival time (the lock is only learned while the camera reports a usable picture)
   */
  pushFace(face: FaceBox, nowMs: number, sampleMs: number = nowMs): void {
    if (!Number.isFinite(sampleMs)) return;
    if (this.#identity) {
      if (face.reset) this.interruptEyeInput(nowMs);
      return;
    }
    // the lock runs on this clock, so `state` can be asked with `nowMs`
    const box = { ...face, tUs: sampleMs * 1000 };
    if (this.#lock.locked) {
      this.#lock.push(box);
      this.#syncGate(nowMs);
    } else if (this.#gate.reason(nowMs) === "ok") this.#lock.learn(box);
  }

  #patient(nowMs: number): PatientState {
    return this.#identity?.state(nowMs) ?? this.#lock.state(nowMs * 1000);
  }

  #checkSubjectContinuity(nowMs: number): void {
    if (this.#identity || !this.#calibrated || !this.#gate.validationIsStale(nowMs)) return;
    if (this.#lock.locked) this.#lock.requireRejoin();
    else this.#subjectInterrupted = true;
  }

  #syncGate(nowMs: number): boolean {
    this.#checkSubjectContinuity(nowMs);
    const patient = this.#patient(nowMs);
    if (!this.#identity && patient === "no-face") this.#lock.requireRejoin();
    const open = !this.#speaking && this.#calibrated && !this.#subjectInterrupted && this.#gate.isOpen(nowMs) &&
      (patient === "off" || patient === "patient") && !this.#identity?.awaitingOpenEyes;
    this.#scanner.setPaused(!open, nowMs);
    if (!open) this.interruptEyeInput(nowMs);
    return open;
  }

  /** Freeze scanning throughout synthesis and playback; reopening requires a new deliberate gesture. */
  setSpeaking(speaking: boolean, nowMs: number): void {
    if (this.#speaking === speaking) return;
    this.#speaking = speaking;
    this.interruptEyeInput(nowMs);
    this.#syncGate(nowMs);
  }

  /** Cancel any partial gesture and require a new open-to-closed transition. */
  interruptEyeInput(nowMs: number): void {
    this.#lastOpenEarliest = null;
    this.#eyes.reset();
    this.#scanner.releaseHold(nowMs);
  }

  /** Eye state from a source image, with optional bounds on when the image was captured. */
  pushEyes(closed: boolean, nowMs: number, sampleMs = nowMs, frameTime?: EyeFrameTime): void {
    if (!Number.isFinite(sampleMs) || sampleMs <= this.#lastEyeSampleMs) return;
    this.#lastEyeSampleMs = sampleMs;
    this.#lastEyeArrival = nowMs;
    this.#gate.onSample(nowMs);
    if (!closed && this.#calibrated && this.#gate.isOpen(nowMs)) this.#identity?.eyesOpened(nowMs);
    if (!this.#syncGate(nowMs)) return;

    const event = this.#eyes.push(sampleMs, closed);
    if (!closed) {
      this.#lastOpenEarliest = frameTime?.earliestMs ?? sampleMs;
      this.#scanner.releaseHold(nowMs);
      return;
    }
    const onset = this.#eyes.pendingOnsetMs ?? event?.onsetMs;
    if (onset === sampleMs) {
      const earliest = this.#lastOpenEarliest ?? sampleMs;
      this.#lastOpenEarliest = null;
      if (!this.#scanner.holdAt(nowMs, earliest, frameTime?.latestMs ?? sampleMs)) {
        this.#eyeRejectedAt = nowMs;
        this.interruptEyeInput(nowMs);
        return;
      }
    }
    if (!event && onset === null) this.#scanner.releaseHold(nowMs);
    if (!event || !this.#scanner.holding) return;

    const position = this.#scanner.position;
    const row = this.#scanner.rows[position.row];
    const label = position.level === "row" ? row?.label : row?.items[position.item]?.label;
    const action = this.#scanner.select(nowMs);
    this.#eyeRejectedAt = null;
    this.#lastPress = { atMs: nowMs, strength: 1, kind: action.kind, label };
    this.#applySelection(action, nowMs);
  }

  /** A nearby person can pause input before adjusting the camera or helping the writer. */
  pausePatient(nowMs: number): void {
    if (!this.patientLocked || !this.#calibrated) return;
    if (this.#identity) this.#identity.pause();
    else this.#lock.requireRejoin();
    this.#syncGate(nowMs);
  }

  #canResume(nowMs: number): boolean {
    return this.#calibrated && !this.#subjectInterrupted && !this.#multipleFaces &&
      this.#gate.isOpen(nowMs) && this.#patient(nowMs) === "rejoin";
  }

  /** This action comes from the operator control, separate from the eye switch. */
  resumePatient(nowMs: number): boolean {
    if (!this.#canResume(nowMs)) return false;
    if (this.#identity) this.#identity.confirm();
    else if (!this.#lock.confirmRejoin(nowMs * 1000)) return false;
    this.interruptEyeInput(nowMs);
    this.#syncGate(nowMs);
    return true;
  }

  tick(nowMs: number): void {
    if (this.#scanner.holding && nowMs - this.#lastEyeArrival > this.#eyes.opts.graceMs) this.interruptEyeInput(nowMs);
    this.#syncGate(nowMs);
    const before = this.#scanner.position;
    const snap = { ...before };
    this.#scanner.tick(nowMs);
    const after = this.#scanner.position;
    if (snap.asleep !== after.asleep || snap.level !== after.level || snap.row !== after.row || snap.item !== after.item) {
      this.#emit([{ type: "changed" }]);
    }
  }

  #applySelection(action: ItemAction, nowMs: number): void {
    const conversation = this.#conversation;
    if (conversation?.reply === null) {
      if (action.kind === "dismiss-question") this.closeQuestion(nowMs);
      else if (action.kind === "reply") {
        const lang = conversation.partnerLanguage;
        this.#conversation = { ...conversation, reply: action.index };
        this.#returnToKeyboard(nowMs);
        this.#emit([{ type: "speak", lang, text: QUESTIONS[conversation.id][lang].answers[action.index] }]);
      } else this.#emit([{ type: "changed" }]);
      return;
    }
    const effects = this.#composer.apply(action);
    this.#refreshRows(nowMs);
    this.#emit(effects.length ? effects : [{ type: "changed" }]);
  }

  #refreshRows(nowMs: number): void {
    const suggestions = this.#predictor.suggest(this.#composer.spoken ? "" : this.#composer.text);
    const key = suggestions.map((s) => s.text).join("|");
    if (key === this.#suggestKey) return;
    this.#suggestKey = key;
    this.#scanner.setRows(buildRows(suggestions, this.#pack), nowMs);
  }

  view(nowMs: number): ViewState {
    let reason: GateReason = "warming-up";
    const patient = this.#patient(nowMs);
    if (this.#calibrated) reason = this.#subjectInterrupted ? "subject-interrupted" : this.#gate.reason(nowMs);
    if (reason === "ok" && patient === "rejoin") reason = "confirm-patient";
    else if (reason === "ok" && patient !== "off" && patient !== "patient") reason = "not-patient";
    else if (reason === "ok" && this.#identity?.awaitingOpenEyes) reason = "open-eyes-to-resume";
    if (reason === "ok" && this.#speaking) reason = "speaking";
    return {
      gate: { open: reason === "ok", reason },
      calibrated: this.#calibrated,
      text: this.#composer.text,
      spoken: this.#composer.spoken,
      scan: {
        ...this.#scanner.position,
        rows: this.#scanner.rows.map((r) => ({
          id: r.id,
          label: r.label,
          items: r.items.map((i) => ({ id: i.id, label: i.label, kind: i.action.kind })),
        })),
      },
      lastPress: this.#lastPress,
      eyes: {
        closed: this.#eyes.closed, progress: this.#eyes.progress,
        holding: this.#scanner.holding, rejectedAtMs: this.#eyeRejectedAt,
      },
      patient,
      resumePending: this.#identity?.needsConfirmation ?? this.#lock.needsRejoin,
      canResume: this.#canResume(nowMs),
      conversation: this.#conversation,
    };
  }

  /** Raw camera/signal readiness, independent of calibration (used by the calibration wizard). */
  signalReason(nowMs: number): GateReason {
    if (this.#identity?.state(nowMs) === "no-face") return "no-face";
    return this.#gate.reason(nowMs);
  }


}
