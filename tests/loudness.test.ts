import { describe, it, expect } from 'vitest';
import { kWeightingCoefs, LoudnessMeter, TruePeakMeter } from '../src/master/loudness.ts';
import { TruePeakLimiter } from '../src/master/limiter.ts';

const SR = 48000;
function sine(freq: number, dbfs: number, sec: number, phase = 0, stereo = true): [Float32Array, Float32Array] {
  const n = Math.round(sec * SR), a = 10 ** (dbfs / 20), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = a * Math.sin((2 * Math.PI * freq * i) / SR + phase); L[i] = v; R[i] = stereo ? v : 0; }
  return [L, R];
}

describe('ITU-R BS.1770-4 loudness', () => {
  it('K-weighting coefficients match the published 48 kHz table', () => {
    const c = kWeightingCoefs(48000);
    const close = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 9));
    close(c.b1, [1.53512485958697, -2.69169618940638, 1.19839281085285]);
    close(c.a1, [1, -1.69065929318241, 0.73248077421585]);
    close(c.a2, [1, -1.99004745483398, 0.99007225036621]);
  });
  it('a stereo 997 Hz sine at −23 dBFS measures −23.0 LUFS (EBU 3341 case 1)', () => {
    const m = new LoudnessMeter(SR); const [L, R] = sine(997, -23, 20); m.push(L, R, L.length);
    expect(m.integrated()).toBeCloseTo(-23, 1);
  });
  it('a single-channel 1 kHz sine at 0 dBFS measures ≈ −3.0 LUFS', () => {
    const m = new LoudnessMeter(SR); const [L, R] = sine(1000, 0, 10, 0, false); m.push(L, R, L.length);
    expect(Math.abs(m.integrated() - -3.01)).toBeLessThan(0.1);
  });
  it('gating ignores silence (EBU 3341 case 3 style)', () => {
    const m = new LoudnessMeter(SR);
    const [L, R] = sine(1000, -20, 10); const z = new Float32Array(SR * 20);
    m.push(z, z, z.length); m.push(L, R, L.length); m.push(z, z, z.length);
    // 400 ms blocks straddling the tone's edges pass the gates and pull the mean
    // down slightly (≈ 0.13 dB for 10 s of tone): expected BS.1770 behaviour.
    expect(Math.abs(m.integrated() - -20)).toBeLessThan(0.15);
  });
  it('loudness range of a −20/−30 LUFS alternation is ≈ 10 LU (EBU 3342 case 1)', () => {
    const m = new LoudnessMeter(SR);
    const [a1, b1] = sine(1000, -20, 20), [a2, b2] = sine(1000, -30, 20);
    m.push(a1, b1, a1.length); m.push(a2, b2, a2.length);
    expect(Math.abs(m.lra() - 10)).toBeLessThan(1);
  });
});

describe('true peak (4× oversampled)', () => {
  it('finds the inter-sample peak of a fs/4 sine sampled at 45°', () => {
    const [L, R] = sine(SR / 4, -6, 1, Math.PI / 4);
    const t = new TruePeakMeter(); t.push(L, R, L.length);
    expect(t.dbfs).toBeCloseTo(-6 - 3.01, 1);
    expect(Math.abs(t.dbtp - -6)).toBeLessThan(0.3);
  });
  it('equals the sample peak for low-frequency signals', () => {
    const [L, R] = sine(100, -3, 1);
    const t = new TruePeakMeter(); t.push(L, R, L.length);
    expect(Math.abs(t.dbtp - -3)).toBeLessThan(0.05);
  });
});

describe('true-peak limiter', () => {
  it('holds the output under its ceiling (true peak) and preserves timing', () => {
    const lim = new TruePeakLimiter(SR, -1.2);
    const n = SR * 4, L = new Float32Array(n), R = new Float32Array(n);
    let s = 12345;
    // Two seconds of loud, noisy bursts, then two seconds of a quiet sine.
    for (let i = 0; i < n; i++) {
      s = (s * 1103515245 + 12345) >>> 0;
      if (i < SR * 2) { const env = (i % 9600) < 600 ? 3 : 0.4; L[i] = env * Math.sin(i * 0.37) * ((s / 4294967296) * 0.5 + 0.5); }
      else L[i] = 0.3 * Math.sin(i * 0.05);
      R[i] = L[i] * 0.8;
    }
    const oL = new Float32Array(n), oR = new Float32Array(n), t = new Float64Array(2);
    const lat = lim.latency;
    for (let i = 0; i < n + lat; i++) { lim.process(i < n ? L[i] : 0, i < n ? R[i] : 0, t); if (i >= lat) { oL[i - lat] = t[0]; oR[i - lat] = t[1]; } }
    const tp = new TruePeakMeter(); tp.push(oL, oR, n);
    expect(tp.dbtp).toBeLessThan(-1.0);
    // Alignment: a quiet stretch passes through unchanged at the same index.
    for (const i0 of [SR * 3, SR * 3 + 777, SR * 3.5]) expect(oL[i0]).toBeCloseTo(L[i0], 3); // release is still settling by < 0.01 dB
  });
  it('is transparent below the ceiling', () => {
    const lim = new TruePeakLimiter(SR, -1);
    const t = new Float64Array(2);
    const x = Array.from({ length: 2000 }, (_, i) => 0.3 * Math.sin(i * 0.05));
    const out: number[] = [];
    for (let i = 0; i < 2000 + lim.latency; i++) { lim.process(x[i] ?? 0, x[i] ?? 0, t); if (i >= lim.latency) out.push(t[0]); }
    out.forEach((v, i) => expect(v).toBeCloseTo(x[i], 9));
    expect(lim.maxReductionDb).toBe(0);
  });
});
