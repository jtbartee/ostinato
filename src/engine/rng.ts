/**
 * Deterministic randomness.
 *
 * - cyrb128 string hash → 128-bit state
 * - sfc32 generator (32-bit integer arithmetic only: bit-exact on every JS engine)
 * - Independent named streams derived from the master seed, so consuming more
 *   numbers in one subsystem never shifts the decisions of another.
 *
 * Composition code must only use these generators. Math.random() is used in
 * exactly one place: `freshSeed()`, which proposes a new seed to the user.
 */
import { ENGINE_VERSION } from './version.ts';

export function hash128(str: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class Rng {
  private a: number; private b: number; private c: number; private d: number;
  constructor(seed: string | [number, number, number, number]) {
    const s = typeof seed === 'string' ? hash128(seed) : seed;
    this.a = s[0] | 0; this.b = s[1] | 0; this.c = s[2] | 0; this.d = s[3] | 0;
    if ((this.a | this.b | this.c | this.d) === 0) this.d = 1;
    for (let i = 0; i < 12; i++) this.uint32(); // warm up
  }
  uint32(): number {
    this.a |= 0; this.b |= 0; this.c |= 0; this.d |= 0;
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }
  /** Uniform in [0, 1). */
  next(): number { return this.uint32() / 4294967296; }
  /** Uniform float in [lo, hi). */
  range(lo: number, hi: number): number { return lo + (hi - lo) * this.next(); }
  /** Uniform integer in [lo, hi] inclusive. */
  int(lo: number, hi: number): number { return lo + Math.floor(this.next() * (hi - lo + 1)); }
  chance(p: number): boolean { return this.next() < p; }
  /** Approximately normal (Irwin–Hall, 4 terms): mean 0, sd ≈ 1. Arithmetic only. */
  normal(): number {
    return (this.next() + this.next() + this.next() + this.next() - 2) * 1.7320508075688772;
  }
  /** Bipolar uniform in [-1, 1). */
  bi(): number { return this.next() * 2 - 1; }
  pick<T>(arr: readonly T[]): T {
    if (arr.length === 0) throw new Error('pick from empty array');
    return arr[Math.floor(this.next() * arr.length)];
  }
  /** Weighted choice. Entries with weight <= 0 are never chosen. */
  weighted<T>(entries: ReadonlyArray<readonly [T, number]>): T {
    let total = 0;
    for (const [, w] of entries) if (w > 0) total += w;
    if (total <= 0) return entries[0][0];
    let r = this.next() * total;
    for (const [v, w] of entries) {
      if (w <= 0) continue;
      r -= w;
      if (r < 0) return v;
    }
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i][1] > 0) return entries[i][0];
    return entries[0][0];
  }
  weightedRecord<K extends string>(rec: Partial<Record<K, number>>): K {
    const keys = Object.keys(rec).sort() as K[]; // sorted: insertion order must not matter
    return this.weighted(keys.map((k) => [k, rec[k] ?? 0] as const));
  }
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  /** Derive an independent child generator. */
  fork(label: string): Rng {
    return new Rng(hash128(`${label}#${this.uint32()}:${this.uint32()}`));
  }
}

/** Named subsystem streams. */
export type StreamName =
  | 'identity' | 'tempo' | 'groove' | 'harmony' | 'motif' | 'development' | 'counterpoint'
  | 'bass' | 'percussion' | 'arrangement' | 'instruments' | 'synthesis' | 'modulation'
  | 'spatial' | 'effects' | 'texture' | 'humanize' | 'transitions' | 'noise' | 'mastering'
  | 'title' | 'dither';

export class SeedStreams {
  readonly seed: string;
  constructor(seed: string) { this.seed = normalizeSeed(seed); }
  /** A fresh generator for a subsystem; same name → same sequence. */
  get(name: StreamName, sub = ''): Rng {
    const major = ENGINE_VERSION.split('.')[0];
    return new Rng(`ostinato/v${major}/${this.seed}/${name}/${sub}`);
  }
}

const SEED_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32

export function normalizeSeed(seed: string): string {
  const s = seed.trim().toUpperCase().replace(/\s+/g, '-');
  return s.length > 0 ? s.slice(0, 64) : '0';
}

/** The only use of nondeterministic randomness: proposing a new seed. */
export function freshSeed(): string {
  const bytes = new Uint8Array(8);
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += SEED_ALPHABET[bytes[i] & 31];
    if (i === 3) out += '-';
  }
  return out;
}

/** Deterministic noise source for audio (seeded, fast, sfc32-based). */
export class NoiseSource {
  private rng: Rng;
  constructor(seed: string) { this.rng = new Rng(seed); }
  /** White noise in [-1, 1). */
  white(): number { return this.rng.uint32() / 2147483648 - 1; }
  uniform(): number { return this.rng.next(); }
}
