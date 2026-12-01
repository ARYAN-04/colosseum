/**
 * Deterministic 32-bit PRNG (xorshift128). The platform seeds it from the
 * simulation config and snapshots its state with every frame, so replay and
 * rollback reproduce the exact stream.
 *
 * Math.random is banned by the linter; this is the only randomness a game may
 * use, always through `TickContext.rng`.
 */
export interface RngState {
  a: number;
  b: number;
  c: number;
  d: number;
}

export interface Rng {
  /** Raw unsigned 32-bit sample. */
  u32(): number;
  /** Uniform float in [0, 1). */
  float(): number;
  /** Uniform integer in [min, max]. */
  int(min: number, max: number): number;
  /** True with probability p (0..1). */
  chance(p: number): boolean;
}

const mix32 = (x: number): number => {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
};

export class SeededRng implements Rng {
  private s: RngState;

  constructor(seed: number) {
    const root = mix32((seed | 0) ^ 0x9e3779b9);
    this.s = {
      a: mix32(root),
      b: mix32(root + 0x85ebca6b),
      c: mix32(root + 0xc2b2ae35),
      d: mix32(root + 0x27d4eb2f),
    };
    if ((this.s.a | this.s.b | this.s.c | this.s.d) === 0) this.s.a = 1;
  }

  get state(): RngState {
    return { ...this.s };
  }

  setState(state: RngState): void {
    this.s = { ...state };
  }

  u32(): number {
    const { a, b, c, d } = this.s;
    const t = (a ^ (a << 11)) >>> 0;
    this.s = {
      a: b,
      b: c,
      c: d,
      d: (d ^ (d >>> 19) ^ t ^ (t >>> 8)) >>> 0,
    };
    return this.s.d;
  }

  float(): number {
    return this.u32() / 0x100000000;
  }

  int(min: number, max: number): number {
    if (max <= min) return min | 0;
    const span = max - min + 1;
    return (min + (this.u32() % span)) | 0;
  }

  chance(p: number): boolean {
    return this.float() < p;
  }
}
