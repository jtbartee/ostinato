import { describe, it, expect } from 'vitest';
import { compose } from '../src/engine/compose.ts';
import { calibrate, applyCalibration, PEAK_CAP } from '../src/render/calibrate.ts';
import { Renderer, STEM_ORDER, type StemName } from '../src/render/renderer.ts';
import { createHash } from 'node:crypto';

const c0 = compose({ root: 9, scale: 'auto', durationSec: 75, character: 'dub', seed: 'RENDER-1' });
const cal = calibrate(c0);
const c = applyCalibration(c0, cal);
const N = c.timing.totalSamples;

function renderAll(chunk: number, stems?: Map<StemName, [Float32Array, Float32Array]>) {
  const r = new Renderer(c);
  const L = new Float32Array(N), R = new Float32Array(N);
  let pos = 0;
  while (!r.done) pos += r.render(L, R, chunk, stems, pos);
  return { L, R, r };
}
const sha = (a: Float32Array) => createHash('sha256').update(new Uint8Array(a.buffer)).digest('hex');

describe('offline renderer', () => {
  const a = renderAll(48000);
  it('produces exactly the requested number of samples, all finite', () => {
    expect(a.r.position).toBe(N);
    expect(a.r.invalidSamples).toBe(0);
    for (let i = 0; i < N; i += 1) if (!Number.isFinite(a.L[i]) || !Number.isFinite(a.R[i])) throw new Error(`NaN at ${i}`);
  });
  it('is bit-identical across runs and independent of chunk size', () => {
    const b = renderAll(1000);
    expect(sha(b.L)).toBe(sha(a.L));
    expect(sha(b.R)).toBe(sha(a.R));
  });
  it('ends in silence (no truncated tail)', () => {
    let tail = 0;
    for (let i = N - 480; i < N; i++) tail = Math.max(tail, Math.abs(a.L[i]), Math.abs(a.R[i]));
    expect(tail).toBeLessThan(1e-3);
  });
  it('leaves premaster headroom', () => {
    let pk = 0;
    for (let i = 0; i < N; i++) pk = Math.max(pk, Math.abs(a.L[i]), Math.abs(a.R[i]));
    expect(20 * Math.log10(pk)).toBeLessThan(-1);
  });
  it('stems sum to the premaster', () => {
    const stems = new Map<StemName, [Float32Array, Float32Array]>();
    for (const g of STEM_ORDER) stems.set(g, [new Float32Array(N), new Float32Array(N)]);
    const s = renderAll(16384, stems);
    let err = 0;
    for (let i = 0; i < N; i++) {
      let l = 0, r = 0;
      for (const [sl, sr] of stems.values()) { l += sl[i]; r += sr[i]; }
      err = Math.max(err, Math.abs(l - s.L[i]), Math.abs(r - s.R[i]));
    }
    expect(err).toBeLessThan(1e-5);
  });
  it('calibration respects the per-instrument peak cap', () => {
    for (const x of cal) if (Number.isFinite(x.peakDbfs)) expect(x.peakDbfs + x.gainDb).toBeLessThanOrEqual(PEAK_CAP + 1e-6);
  });
});
