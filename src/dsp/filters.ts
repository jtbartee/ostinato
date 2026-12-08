/**
 * Filters.
 *
 * Svf: Zavalishin's topology-preserving-transform state-variable filter. It is
 * unconditionally stable for any cutoff below Nyquist and any positive damping,
 * and tolerates audio-rate parameter modulation without blowing up.
 * Biquad: RBJ cookbook designs in transposed direct form II (static EQ).
 */
import { SR, clamp } from './core.ts';

export class Svf {
  private ic1 = 0;
  private ic2 = 0;
  private g = 0;
  private k = 1.4142;
  private a1 = 0; private a2 = 0; private a3 = 0;
  lp = 0; bp = 0; hp = 0;
  set(cutoff: number, q: number): void {
    const fc = clamp(cutoff, 10, SR * 0.47);
    this.g = Math.tan((Math.PI * fc) / SR);
    this.k = 1 / Math.max(0.05, q);
    this.a1 = 1 / (1 + this.g * (this.g + this.k));
    this.a2 = this.g * this.a1;
    this.a3 = this.g * this.a2;
  }
  /** Process one sample; outputs available in lp / bp / hp. Returns lp. */
  process(x: number): number {
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2;
    this.bp = v1;
    this.hp = x - this.k * v1 - v2;
    return v2;
  }
  reset(): void { this.ic1 = 0; this.ic2 = 0; this.lp = 0; this.bp = 0; this.hp = 0; }
  /** Flush denormal-range state (called occasionally from feedback paths). */
  sanitize(): void {
    if (!(Math.abs(this.ic1) > 1e-25)) this.ic1 = 0;
    if (!(Math.abs(this.ic2) > 1e-25)) this.ic2 = 0;
  }
}

/** One-pole lowpass (exponential smoother) with cutoff in Hz. */
export class OnePole {
  private z = 0;
  private a = 0;
  constructor(cutoff = 1000) { this.set(cutoff); }
  set(cutoff: number): void { this.a = 1 - Math.exp((-2 * Math.PI * clamp(cutoff, 1, SR * 0.49)) / SR); }
  lp(x: number): number { this.z += this.a * (x - this.z); return this.z; }
  hp(x: number): number { this.z += this.a * (x - this.z); return x - this.z; }
  reset(v = 0): void { this.z = v; }
  get value(): number { return this.z; }
}

export type BiquadType = 'lowpass' | 'highpass' | 'bandpass' | 'peak' | 'lowshelf' | 'highshelf';

export class Biquad {
  b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0;
  private z1 = 0; private z2 = 0;
  constructor(type?: BiquadType, f?: number, q?: number, gainDb?: number, sr = SR) {
    if (type) this.design(type, f ?? 1000, q ?? 0.707, gainDb ?? 0, sr);
  }
  design(type: BiquadType, f: number, q: number, gainDb: number, sr = SR): this {
    const w0 = (2 * Math.PI * clamp(f, 1, sr * 0.49)) / sr;
    const cos = Math.cos(w0), sin = Math.sin(w0);
    const A = Math.pow(10, gainDb / 40);
    const alpha = sin / (2 * Math.max(1e-3, q));
    let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
    switch (type) {
      case 'lowpass': b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
      case 'highpass': b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
      case 'bandpass': b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
      case 'peak': b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A; break;
      case 'lowshelf': {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * cos + s); b1 = 2 * A * ((A - 1) - (A + 1) * cos); b2 = A * ((A + 1) - (A - 1) * cos - s);
        a0 = (A + 1) + (A - 1) * cos + s; a1 = -2 * ((A - 1) + (A + 1) * cos); a2 = (A + 1) + (A - 1) * cos - s; break;
      }
      case 'highshelf': {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) + (A - 1) * cos + s); b1 = -2 * A * ((A - 1) + (A + 1) * cos); b2 = A * ((A + 1) + (A - 1) * cos - s);
        a0 = (A + 1) - (A - 1) * cos + s; a1 = 2 * ((A - 1) - (A + 1) * cos); a2 = (A + 1) - (A - 1) * cos - s; break;
      }
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  setCoefs(b0: number, b1: number, b2: number, a1: number, a2: number): this {
    this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2; return this;
  }
  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
  processBlock(buf: Float32Array, n: number): void {
    let z1 = this.z1, z2 = this.z2;
    const b0 = this.b0, b1 = this.b1, b2 = this.b2, a1 = this.a1, a2 = this.a2;
    for (let i = 0; i < n; i++) {
      const x = buf[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      buf[i] = y;
    }
    if (!(Math.abs(z1) > 1e-25)) z1 = 0;
    if (!(Math.abs(z2) > 1e-25)) z2 = 0;
    this.z1 = z1; this.z2 = z2;
  }
  reset(): void { this.z1 = 0; this.z2 = 0; }
  /** Magnitude response |H(e^jw)| at frequency f. */
  magnitude(f: number, sr = SR): number {
    const w = (2 * Math.PI * f) / sr;
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = this.b0 + this.b1 * c1 + this.b2 * c2, ni = -(this.b1 * s1 + this.b2 * s2);
    const dr = 1 + this.a1 * c1 + this.a2 * c2, di = -(this.a1 * s1 + this.a2 * s2);
    return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  }
}

/** First-order allpass (Schroeder form) used in diffusion networks. */
export class Allpass {
  private buf: Float32Array;
  private w = 0;
  private len: number;
  private g: number;
  constructor(len: number, g: number) { this.len = len; this.g = g; this.buf = new Float32Array(len); }
  process(x: number): number {
    const d = this.buf[this.w];
    const v = x + this.g * d;
    this.buf[this.w] = v;
    this.w = this.w + 1 === this.len ? 0 : this.w + 1;
    return d - this.g * v;
  }
  clear(): void { this.buf.fill(0); }
}
