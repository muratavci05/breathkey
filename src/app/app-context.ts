import type { Engine } from "../core/engine.ts";
import type { LanguageCode } from "../core/language.ts";
import type { MessageKey } from "../lang/index.ts";
import type { BreathKeyBridge, BreathKeyConfig } from "./bridge.ts";
import type { Sound } from "./sound.ts";
import type { SignalSource } from "./source.ts";
import type { WriterState } from "./writer-camera.ts";

export type Phase = "welcome" | "calibrate" | "run" | "lab";

/** What the views may see of the running app. The values are live: engine and source change per session. */
export interface AppContext {
  readonly bridge: BreathKeyBridge;
  readonly sound: Sound;
  readonly autopilot: boolean;
  readonly cfg: BreathKeyConfig;
  readonly engine: Engine;
  readonly source: SignalSource | null;
  readonly phase: Phase;
  /** The language the writer types in. */
  readonly lang: LanguageCode;
  readonly partnerLanguage: LanguageCode;
  /** Local face matching, or null when the session does not use it. */
  readonly writerState: WriterState | null;
  readonly notice: MessageKey | null;
  t(key: MessageKey, params?: Record<string, string | number>): string;
  persist(patch: Partial<BreathKeyConfig>): Promise<void>;
  showNotice(key: MessageKey | null): void;
}
