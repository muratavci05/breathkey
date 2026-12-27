interface Job {
  key: string;
  confirmed: (() => boolean) | null;
  audio: Promise<Buffer | null>;
}

/** Retain one draft in memory and render serially. Only a confirmed request may outlive an edit. */
export class SpeechPreparation {
  #draft: Job | null = null;
  #active: Job | null = null;
  #previous: Promise<unknown> = Promise.resolve();
  readonly #cancelRender: () => void;

  constructor(cancelRender: () => void = () => undefined) {
    this.#cancelRender = cancelRender;
  }

  prepare(key: string, render: () => Promise<Buffer | null>): Promise<Buffer | null> {
    const job = this.#draft?.key === key ? this.#draft : this.#queue(key, render, null);
    return job.audio;
  }

  confirm(key: string, render: () => Promise<Buffer | null>, active: () => boolean): Promise<Buffer | null> {
    const job = this.#draft?.key === key ? this.#draft : this.#queue(key, render, active);
    job.confirmed = active;
    if (this.#active && this.#active !== job && !this.#active.confirmed?.()) this.#cancelRender();
    return job.audio;
  }

  clear(): void {
    this.#draft = null;
    if (this.#active && !this.#active.confirmed?.()) this.#cancelRender();
  }

  #queue(key: string, render: () => Promise<Buffer | null>, confirmed: (() => boolean) | null): Job {
    const job: Job = {
      key,
      confirmed,
      audio: this.#previous.then(async () => {
        const current = job.confirmed ? job.confirmed() : this.#draft === job;
        if (!current) return null;
        this.#active = job;
        try {
          return await render();
        } finally {
          this.#active = null;
        }
      }).catch(() => null),
    };
    this.#draft = job;
    this.#previous = job.audio.then((audio) => {
      // Failed previews can be retried on confirmation. Successful ones stay until the draft changes.
      if (audio === null && this.#draft === job) this.#draft = null;
    });
    return job;
  }
}
