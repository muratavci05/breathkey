/** Small, dependency-free signal helpers. All time constants are in seconds. */

/** Exponential smoother driven by real elapsed time, so irregular sample rates behave identically. */
export class TimeEma {
  value = 0;
  readonly tauS: number;
  #primed = false;

  constructor(tauS: number) {
    if (!(tauS > 0)) throw new RangeError("tauS must be > 0");
    this.tauS = tauS;
  }

  get primed(): boolean {
    return this.#primed;
  }

  reset(seed?: number): void {
    if (seed === undefined) {
      this.#primed = false;
      this.value = 0;
    } else {
      this.#primed = true;
      this.value = seed;
    }
  }

  update(x: number, dtS: number): number {
    if (!this.#primed) {
      this.#primed = true;
      this.value = x;
      return x;
    }
    const a = 1 - Math.exp(-Math.max(0, dtS) / this.tauS);
    this.value += (x - this.value) * a;
    return this.value;
  }
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = Math.min(1, Math.max(0, p)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

export function median(values: readonly number[]): number {
  return percentile(values, 0.5);
}

/** Deterministic PRNG (mulberry32) so simulations and tests are reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box-Muller normal sample from a uniform source. */
export function gaussian(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
