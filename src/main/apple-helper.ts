import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { LanguageCode } from "../core/language.ts";

interface Reply {
  id: number;
  text?: string;
  wav?: string;
}

/**
 * Keeps one native process with Apple's translator and system voices open. A failed or stuck process
 * answers null to everything it was asked, and the next request starts a new one.
 */
export class AppleHelper {
  readonly #program: string;
  readonly #args: readonly string[];
  readonly #timeoutMs: number;
  #child: ChildProcess | null = null;
  #nextId = 1;
  readonly #waiting = new Map<number, (reply: Reply | null) => void>();

  constructor(program: string, args: readonly string[] = [], timeoutMs = 12_000) {
    this.#program = program;
    this.#args = args;
    this.#timeoutMs = timeoutMs;
  }

  async translate(text: string, source: LanguageCode, target: LanguageCode): Promise<string | null> {
    const reply = await this.#request({ text, source, target });
    return typeof reply?.text === "string" && reply.text.trim() ? reply.text.trim() : null;
  }

  async speech(text: string, voice: string, locale: string): Promise<Buffer | null> {
    const reply = await this.#request({ text, voice, locale });
    const audio = typeof reply?.wav === "string" ? Buffer.from(reply.wav, "base64") : null;
    return audio && audio.length > 44 && audio.toString("ascii", 0, 4) === "RIFF" ? audio : null;
  }

  stop(): void {
    const child = this.#child;
    this.#child = null;
    child?.kill();
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const resolve of waiting) resolve(null);
  }

  #request(body: object): Promise<Reply | null> {
    const child = this.#child ?? this.#start();
    const id = this.#nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        console.warn("[BreathKey] the local language helper did not answer in time.");
        this.stop();
      }, this.#timeoutMs);
      this.#waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      child.stdin?.write(JSON.stringify({ id, ...body }) + "\n");
    });
  }

  #start(): ChildProcess {
    const child = spawn(this.#program, this.#args, { stdio: ["pipe", "pipe", "ignore"] });
    this.#child = child;
    const lost = () => {
      if (this.#child === child) this.stop();
    };
    child.on("error", lost);
    child.on("close", lost);
    child.stdin.on("error", lost);
    createInterface({ input: child.stdout }).on("line", (line) => {
      let reply: Reply | null = null;
      try {
        reply = JSON.parse(line) as Reply | null;
      } catch {
        return;
      }
      const resolve = reply && this.#waiting.get(reply.id);
      if (!reply || !resolve) return;
      this.#waiting.delete(reply.id);
      resolve(reply);
    });
    return child;
  }
}
