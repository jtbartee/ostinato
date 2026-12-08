/**
 * DSP primitives.
 *
 * - Sine via a 4096-point table with linear interpolation (error < -120 dB).
 * - PolyBLEP / PolyBLAMP residuals for band-limited saw, pulse and triangle.
 * - First-order antiderivative anti-aliasing (ADAA) for the soft saturator:
 *   y = (F(x[n]) − F(x[n−1])) / (x[n] − x[n−1]), f(x) = x/√(1+x²), F(x) = √(1+x²).
 *   This suppresses aliasing from the nonlinearity without explicit oversampling.
 */
import { SAMPLE_RATE } from '../engine/version.ts';

export const SR = SAMPLE_RATE;
export const INV_SR = 1 / SR;
export const TWO_PI = Math.PI * 2;

const TABLE_SIZE = 4096;
export const SINE = new Float32Array(TABLE_SIZE + 1);
for (let i = 0; i <= TABLE_SIZE; i++) SINE[i] = Math.sin((i / TABLE_SIZE) * TWO_PI);

/** sin(2π·phase) for phase in [0, 1). */
export function sin1(phase: number): number {
  const p = phase - Math.floor(phase);
  const x = p * TABLE_SIZE;
  const i = x | 0;
  const f = x - i;
  return SINE[i] + (SINE[i + 1] - SINE[i]) * f;
}

/** PolyBLEP residual for a unit step at phase t (0..1), phase increment dt. */
export function polyBlep(t: number, dt: number): number {
  if (t < dt) { const x = t / dt; return x + x - x * x - 1; }
  if (t > 1 - dt) { const x = (t - 1) / dt; return x * x + x + x + 1; }
  return 0;
}

/** PolyBLAMP residual (integrated BLEP) for slope discontinuities. */
export function polyBlamp(t: number, dt: number): number {
  if (t < dt) { const x = t / dt - 1; return (-1 / 3) * x * x * x; }
  if (t > 1 - dt) { const x = (t - 1) / dt + 1; return (1 / 3) * x * x * x; }
  return 0;
}

export function dbToGain(db: number): number { return Math.pow(10, db / 20); }
export function gainToDb(g: number): number { return 20 * Math.log10(Math.max(1e-12, g)); }

export function clamp(x: number, lo: number, hi: number): number { return x < lo ? lo : x > hi ? hi : x; }

/** Antialiased soft saturator (ADAA-1 on x/√(1+x²)), with optional asymmetry for even harmonics. */
export class SoftSat {
  private x1 = 0;
  private F1 = 1;
  private bias: number;
  private biasOut: number;
  constructor(asym = 0) { this.bias = asym; this.biasOut = asym / Math.sqrt(1 + asym * asym); this.F1 = Math.sqrt(1 + asym * asym); this.x1 = asym; }
  process(xIn: number): number {
    const x = xIn + this.bias;
    const F = Math.sqrt(1 + x * x);
    const d = x - this.x1;
    let y: number;
    if (d > 1e-5 || d < -1e-5) y = (F - this.F1) / d;
    else { const m = 0.5 * (x + this.x1); y = m / Math.sqrt(1 + m * m); }
    this.x1 = x; this.F1 = F;
    return y - this.biasOut;
  }
  reset(): void { this.x1 = this.bias; this.F1 = Math.sqrt(1 + this.bias * this.bias); }
}

/** Interpolated circular delay line (Float32). */
export class DelayLine {
  readonly buf: Float32Array;
  readonly mask: number;
  private w = 0;
  constructor(maxSamples: number) {
    let n = 1;
    while (n < maxSamples + 4) n <<= 1;
    this.buf = new Float32Array(n);
    this.mask = n - 1;
  }
  write(x: number): void { this.buf[this.w] = x; this.w = (this.w + 1) & this.mask; }
  /** Read `d` samples behind the most recent write (d ≥ 1), linear interpolation. */
  read(d: number): number {
    const p = this.w - d;
    const i = Math.floor(p);
    const f = p - i;
    const a = this.buf[(i - 1) & this.mask];
    const b = this.buf[i & this.mask];
    return a + (b - a) * f;
  }
  /** Cubic Hermite read for modulated delays (less HF loss than linear). */
  readCubic(d: number): number {
    const p = this.w - 1 - d;
    const i = Math.floor(p);
    const f = p - i;
    const m = this.mask, b = this.buf;
    const y0 = b[(i - 1) & m], y1 = b[i & m], y2 = b[(i + 1) & m], y3 = b[(i + 2) & m];
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * f + c2) * f + c1) * f + y1;
  }
  readInt(d: number): number { return this.buf[(this.w - d) & this.mask]; }
  clear(): void { this.buf.fill(0); }
}

/** Slow seeded random walk (smoothed), output roughly in [-1, 1]. Used for drift and wow. */
export class Drift {
  private v = 0;
  private target = 0;
  private counter = 0;
  private readonly period: number;
  private readonly next: () => number;
  private readonly coef: number;
  constructor(rateHz: number, next: () => number) {
    this.period = Math.max(1, Math.round(SR / Math.max(0.01, rateHz)));
    this.next = next;
    this.target = next();
    this.v = this.target;
    this.coef = 1 - Math.exp(-1 / (this.period * 0.5));
  }
  /** Advance n samples, return current value. */
  step(n: number): number {
    this.counter += n;
    if (this.counter >= this.period) { this.counter -= this.period; this.target = this.next(); }
    this.v += (this.target - this.v) * (1 - Math.pow(1 - this.coef, n));
    return this.v;
  }
}
