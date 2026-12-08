import { describe, it, expect } from 'vitest';
import { Svf, Biquad } from '../src/dsp/filters.ts';
import { SoftSat, polyBlep, SR } from '../src/dsp/core.ts';
import { FdnReverb, StereoDelay } from '../src/dsp/reverb.ts';
import { Widener } from '../src/dsp/effects.ts';
import { Rng } from '../src/engine/rng.ts';

const finite = (a: ArrayLike<number>) => Array.prototype.every.call(a, (x: number) => Number.isFinite(x));

describe('filters', () => {
  it('TPT SVF stays stable under extreme audio-rate modulation', () => {
    const f = new Svf();
    const r = new Rng('svf');
    let mx = 0;
    for (let i = 0; i < 200000; i++) {
      if (i % 3 === 0) f.set(20 + r.next() * 22000, 0.5 + r.next() * 30);
      const y = f.process(r.next() * 2 - 1);
      expect(Number.isFinite(y)).toBe(true);
      mx = Math.max(mx, Math.abs(y));
    }
    expect(mx).toBeLessThan(200);
  });
  it('biquad designs have the requested response', () => {
    expect(new Biquad('lowpass', 1000, 0.7071).magnitude(1000)).toBeCloseTo(Math.SQRT1_2, 3);
    expect(new Biquad('peak', 2000, 1, 6).magnitude(2000)).toBeCloseTo(10 ** (6 / 20), 3);
    expect(new Biquad('highshelf', 8000, 0.7, -3).magnitude(20000)).toBeCloseTo(10 ** (-3 / 20), 1);
  });
});

describe('oscillators & nonlinearities', () => {
  it('polyBLEP saw has far less aliasing than a naive saw', () => {
    const N = 4800, K = 293, dt = K / N;
    const alias = (bl: boolean) => {
      const x = new Float64Array(N);
      for (let n = 0; n < N; n++) { const p = (n * dt) % 1; x[n] = 2 * p - 1 - (bl ? polyBlep(p, dt) : 0); }
      let ea = 0, eh = 0;
      for (let k = 1; k < N / 2; k++) {
        let re = 0, im = 0;
        for (let n = 0; n < N; n++) { re += x[n] * Math.cos((2 * Math.PI * k * n) / N); im -= x[n] * Math.sin((2 * Math.PI * k * n) / N); }
        if (k % K === 0) eh += re * re + im * im; else ea += re * re + im * im;
      }
      return 10 * Math.log10(ea / eh);
    };
    expect(alias(true)).toBeLessThan(alias(false) - 12);
  });
  it('ADAA saturator is bounded, odd-ish and silent for silence', () => {
    const s = new SoftSat(0);
    for (let i = 0; i < 100; i++) expect(s.process(0)).toBeCloseTo(0, 12);
    for (let i = 0; i < 1000; i++) { const y = s.process(Math.sin(i * 0.3) * 50); expect(Math.abs(y)).toBeLessThanOrEqual(1.0001); }
    const a = new SoftSat(0.1);
    for (let i = 0; i < 1000; i++) a.process(0);
    expect(Math.abs(a.process(0))).toBeLessThan(1e-9); // asymmetry adds no DC at rest
  });
});

describe('spatial effects', () => {
  it('FDN reverb decays to silence at the requested rate and never blows up', () => {
    const rv = new FdnReverb({ size: 1, decay: 2, damping: 0.4, preDelayMs: 20, width: 1, mod: 0.6 }, new Rng('rv'));
    const B = 128, inL = new Float32Array(B), inR = new Float32Array(B), oL = new Float32Array(B), oR = new Float32Array(B);
    inL[0] = 1; inR[0] = 1;
    let early = 0, late = 0;
    for (let b = 0; b < (SR * 6) / B; b++) {
      rv.process(inL, inR, oL, oR, B);
      inL[0] = 0; inR[0] = 0;
      expect(finite(oL) && finite(oR)).toBe(true);
      let e = 0; for (let i = 0; i < B; i++) e += oL[i] * oL[i] + oR[i] * oR[i];
      const t = (b * B) / SR;
      if (t > 0.1 && t < 0.3) early += e;
      if (t > 4.1 && t < 4.3) late += e;
    }
    // Two decay times (4 s) later the level must be ≥ 80 dB down (60 dB per decay time, damping adds more).
    expect(10 * Math.log10(late / early)).toBeLessThan(-80);
  });
  it('tempo delay stays stable at maximum feedback', () => {
    const d = new StereoDelay({ beats: 0.75, beatsR: 0.75, feedback: 0.75, lowCut: 200, highCut: 4000, diffusion: 0.6, modDepth: 2.5, drive: 0.35 }, 120, new Rng('dl'));
    const B = 128, iL = new Float32Array(B), iR = new Float32Array(B), oL = new Float32Array(B), oR = new Float32Array(B);
    const r = new Rng('n');
    let mx = 0;
    for (let b = 0; b < (SR * 20) / B; b++) {
      for (let i = 0; i < B; i++) { iL[i] = b < 400 ? r.bi() : 0; iR[i] = iL[i]; }
      d.setFeedbackMul(1.25);
      d.process(iL, iR, oL, oR, B);
      for (let i = 0; i < B; i++) mx = Math.max(mx, Math.abs(oL[i]), Math.abs(oR[i]));
    }
    expect(mx).toBeLessThan(4);
  });
  it('the widener is exactly mono-compatible', () => {
    const w = new Widener(0.8, new Rng('w'));
    const B = 512, L = new Float32Array(B), R = new Float32Array(B);
    const r = new Rng('x');
    for (let i = 0; i < B; i++) { L[i] = r.bi(); R[i] = L[i] * 0.5; }
    const sum = Array.from(L, (l, i) => l + R[i]);
    w.process(L, R, B, 1);
    for (let i = 0; i < B; i++) expect(L[i] + R[i]).toBeCloseTo(sum[i], 5);
  });
});
