import type { WriterCandidate } from "../core/writer-match.ts";

type WorkerReply = { faces: WriterCandidate[] } | { error: string };
const MODEL_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 6_000;

/** There is at most one bitmap in flight. Ending the camera also ends inference and frees its model. */
class WriterWorker {
  readonly #worker = new Worker(new URL("./writer-worker.js", import.meta.url), { name: "BreathKey face tracking" });
  #cancel: ((reason: Error) => void) | null = null;
  #closed = false;

  load(): Promise<WriterCandidate[]> {
    return this.#request(null, MODEL_TIMEOUT_MS);
  }

  async detect(canvas: HTMLCanvasElement): Promise<WriterCandidate[]> {
    const frame = await createImageBitmap(canvas);
    try {
      return await this.#request(frame, FRAME_TIMEOUT_MS);
    } finally {
      frame.close();
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#worker.terminate();
    this.#cancel?.(new Error("Face tracking closed."));
  }

  #request(frame: ImageBitmap | null, timeoutMs: number): Promise<WriterCandidate[]> {
    if (this.#closed || this.#cancel) return Promise.reject(new Error("Face tracking is unavailable."));
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        this.#worker.onmessage = null;
        this.#worker.onerror = null;
        this.#worker.onmessageerror = null;
        this.#cancel = null;
      };
      this.#cancel = (error) => {
        cleanup();
        reject(error);
      };
      const timeout = setTimeout(() => this.#cancel?.(new Error("Face tracking stopped responding.")), timeoutMs);
      this.#worker.onerror = (event) => {
        event.preventDefault();
        this.#cancel?.(new Error(event.message || "Face tracking worker stopped."));
      };
      this.#worker.onmessageerror = () => this.#cancel?.(new Error("Face tracking returned an unreadable result."));
      this.#worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        cleanup();
        if ("error" in data) reject(new Error(data.error));
        else resolve(data.faces);
      };
      try {
        this.#worker.postMessage(frame, frame ? [frame] : []);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }
}

interface WarmWorker {
  worker: WriterWorker;
  ready: Promise<WriterCandidate[]>;
  expiry: ReturnType<typeof setTimeout>;
}
let waiting: WarmWorker | null = null;

function startWriterWorker(): WarmWorker {
  const worker = new WriterWorker();
  const ready = worker.load();
  const expiry = setTimeout(() => {
    if (waiting?.worker === worker) waiting = null;
    worker.close();
  }, 45_000);
  return { worker, ready, expiry };
}

export function warmWriterWorker(): void {
  if (waiting) return;
  let warmed: WarmWorker;
  try {
    warmed = startWriterWorker();
  } catch {
    // Camera startup surfaces the error if the worker cannot be started.
    return;
  }
  waiting = warmed;
  void warmed.ready.catch(() => {
    if (waiting !== warmed) return;
    waiting = null;
    clearTimeout(warmed.expiry);
    warmed.worker.close();
  });
}

export function takeWriterWorker(): WarmWorker {
  const warmed = waiting ?? startWriterWorker();
  waiting = null;
  clearTimeout(warmed.expiry);
  return warmed;
}
