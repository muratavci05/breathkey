/** Owns the animation callback for an active session. An update failure ends that loop. */
export class FrameLoop {
  #frame: number | null = null;
  #active = false;

  start(update: FrameRequestCallback, onError: (error: unknown) => void): void {
    if (this.#active) return;
    this.#active = true;
    const frame: FrameRequestCallback = (now) => {
      this.#frame = null;
      if (!this.#active) return;
      try {
        update(now);
      } catch (error) {
        this.stop();
        onError(error);
        return;
      }
      if (this.#active) this.#frame = requestAnimationFrame(frame);
    };
    this.#frame = requestAnimationFrame(frame);
  }

  stop(): void {
    this.#active = false;
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#frame = null;
  }
}
