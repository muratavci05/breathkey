/**
 * Quitting while a SmartSpectra session is still alive crashes the app: the session's native threads
 * keep calling back into JavaScript while Electron is already tearing JavaScript down (koffi then
 * aborts the process). This was seen on a real quit right after a camera session.
 *
 * The SDK binding destroys each session when its window closes, but asynchronously, and it does not
 * expose that teardown. This tracker wraps the SDK class so the app can wait until every started
 * session has been destroyed and its native teardown has finished, and only then quit.
 */
interface SessionClass {
  prototype: {
    start(...args: unknown[]): unknown;
    destroy(...args: unknown[]): unknown;
  };
}

export interface SessionTracker {
  /** Sessions started and not yet destroyed, plus native teardowns still running. */
  readonly busy: number;
  /** Resolves true once nothing is busy, or false when `timeoutMs` passed first. */
  settled(timeoutMs: number, pollMs?: number): Promise<boolean>;
}

export function trackSessions(cls: SessionClass): SessionTracker {
  const live = new Set<object>();
  const pending = new Set<Promise<unknown>>();
  const proto = cls.prototype;
  const start = proto.start;
  const destroy = proto.destroy;

  proto.start = function (this: object, ...args: unknown[]) {
    live.add(this);
    return start.apply(this, args);
  };
  proto.destroy = function (this: object, ...args: unknown[]) {
    live.delete(this);
    let done: Promise<unknown>;
    try {
      done = Promise.resolve(destroy.apply(this, args));
    } catch (error) {
      done = Promise.reject(error);
    }
    const tracked = done.then(() => undefined, () => undefined);
    pending.add(tracked);
    void tracked.then(() => pending.delete(tracked));
    return done;
  };

  return {
    get busy() {
      return live.size + pending.size;
    },
    settled(timeoutMs: number, pollMs = 50): Promise<boolean> {
      const deadline = Date.now() + timeoutMs;
      return new Promise((resolve) => {
        const check = () => {
          if (live.size + pending.size === 0) return resolve(true);
          if (Date.now() >= deadline) return resolve(false);
          setTimeout(check, pollMs);
        };
        check();
      });
    },
  };
}
