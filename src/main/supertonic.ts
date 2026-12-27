import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

interface Utterance {
  text: string;
  style: "F1" | "M1";
  lang: "de" | "tr";
}

/** One local model serves successive utterances. The caller serializes render requests. */
export function startSupertonic(program: string, args: string[]) {
  const child = spawn(program, args, {
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, HF_HUB_OFFLINE: "1" },
  });
  const lines = createInterface({ input: child.stdout });
  let running = true;
  let finish: ((audio: Buffer | null) => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let requestedAt = 0;

  function complete(audio: Buffer | null): void {
    const resolve = finish;
    finish = undefined;
    clearTimeout(timeout);
    if (resolve) {
      console.info(`[BreathKey] local speech synthesis ${audio ? "ready" : "failed"} after ${Math.round(performance.now() - requestedAt)} ms`);
      resolve(audio);
    }
  }

  lines.on("line", (line) => {
    if (line === "warmup_error") {
      console.warn("[BreathKey] local speech model warm-up failed.");
      return;
    }
    if (line === "ready") {
      console.info("[BreathKey] local speech model ready.");
      return;
    }
    if (line === "error" || /^error [A-Za-z]+$/.test(line)) {
      console.warn("[BreathKey] local speech model reported a synthesis error.");
      complete(null);
    }
    if (!finish || !line.startsWith("wav ")) return;
    const audio = Buffer.from(line.slice(4), "base64");
    complete(audio.length > 44 && audio.length <= 8_000_000 &&
      audio.toString("ascii", 0, 4) === "RIFF" && audio.toString("ascii", 8, 12) === "WAVE" ? audio : null);
  });
  const closed = new Promise<void>((resolve) => {
    child.once("close", (code, signal) => {
      if (finish) console.warn(`[BreathKey] local speech worker exited during synthesis (${code ?? signal}).`);
      running = false;
      complete(null);
      resolve();
    });
  });
  child.on("error", () => { running = false; });
  child.stdin.on("error", () => {
    running = false;
    child.kill();
  });

  return {
    get running() { return running; },
    render(utterance: Utterance): Promise<Buffer | null> {
      if (!running || finish) return Promise.resolve(null);
      return new Promise((resolve) => {
        finish = resolve;
        requestedAt = performance.now();
        timeout = setTimeout(() => {
          console.warn("[BreathKey] local speech synthesis reached its time limit.");
          running = false;
          child.kill();
          complete(null);
        }, 20_000);
        child.stdin.write(JSON.stringify(utterance) + "\n");
      });
    },
    async stop(): Promise<void> {
      running = false;
      child.kill();
      const terminate = setTimeout(() => child.kill("SIGKILL"), 1500);
      try {
        await closed;
      } finally {
        clearTimeout(terminate);
      }
    },
  };
}
