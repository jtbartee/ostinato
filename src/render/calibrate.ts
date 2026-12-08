/**
 * Automated gain staging.
 *
 * Each instrument is rendered in isolation (dry, unity gain, no automation) over
 * an excerpt of its own busiest passage, so the measurement reflects the actual
 * patch, register, density and articulation it will play. Its K-weighted
 * loudness (gated like BS.1770) sets gainDb so that, at full section level, it
 * sits at its role's target relative to the primary motif:
 *
 *   gainDb = (MOTIF_REF + mixOffset(role)) − measured
 *
 * A mix-bus trim then aims the dense part of the premaster near −20 LUFS,
 * leaving ~6 dB of headroom for the mastering stage.
 */
import { SR } from '../dsp/core.ts';
import { LEAD_IN_SEC } from '../engine/compose.ts';
import { PPQ } from '../engine/version.ts';
import type { Composition } from '../engine/types.ts';
import { KFilter } from '../master/loudness.ts';
import { Renderer } from './renderer.ts';

/** Loudness (LUFS) the primary motif is calibrated to inside the premaster. */
export const MOTIF_REF = -24;
const EXCERPT_SEC = 10;
/** Maximum sample peak (dBFS) any single calibrated instrument may contribute. */
export const PEAK_CAP = -9;

export interface CalibrationResult {
  inst: number;
  measuredLufs: number;
  /** Sample peak of the isolated excerpt at unity gain (dBFS). */
  peakDbfs: number;
  gainDb: number;
  /** True when the gain was limited by PEAK_CAP rather than the loudness target. */
  peakCapped: boolean;
  excerptStartSec: number;
}

function gatedLoudness(L: Float32Array, R: Float32Array): number {
  const kl = new KFilter(SR), kr = new KFilter(SR);
  const blk = Math.round(SR * 0.4), hop = Math.round(SR * 0.1);
  const ms: number[] = [];
  const sq = new Float64Array(L.length);
  for (let i = 0; i < L.length; i++) { const a = kl.process(L[i]), b = kr.process(R[i]); sq[i] = a * a + b * b; }
  for (let s = 0; s + blk <= L.length; s += hop) {
    let acc = 0;
    for (let i = s; i < s + blk; i++) acc += sq[i];
    ms.push(acc / blk);
  }
  const lufs = (z: number) => -0.691 + 10 * Math.log10(Math.max(z, 1e-20));
  const abs = ms.filter((z) => lufs(z) > -70);
  if (!abs.length) return -Infinity;
  const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const g = abs.filter((z) => lufs(z) > rel);
  return lufs(g.reduce((a, b) => a + b, 0) / g.length);
}

/** Find the start tick of the window with the most note onsets for an instrument. */
function busiestWindow(c: Composition, inst: number, windowTicks: number): number {
  const ticks = c.events.filter((e) => e.inst === inst).map((e) => e.tick).sort((a, b) => a - b);
  if (!ticks.length) return 0;
  let best = ticks[0], bestN = 0, j = 0;
  for (let i = 0; i < ticks.length; i++) {
    while (ticks[i] - ticks[j] > windowTicks) j++;
    if (i - j + 1 > bestN) { bestN = i - j + 1; best = ticks[j]; }
  }
  return best;
}

export function calibrate(c: Composition, onProgress?: (f: number) => void): CalibrationResult[] {
  const ticksPerSec = (c.tempo / 60) * PPQ;
  const results: CalibrationResult[] = [];
  const n = c.instruments.length;
  for (const spec of c.instruments) {
    const startTick = busiestWindow(c, spec.index, EXCERPT_SEC * ticksPerSec);
    // Begin slightly before the first onset so attacks are captured whole.
    const startSample = Math.max(0, Math.round((LEAD_IN_SEC + startTick / ticksPerSec) * SR) - Math.round(0.02 * SR));
    const len = Math.min(Math.round(EXCERPT_SEC * SR), c.timing.totalSamples - startSample);
    const gainOverride = c.instruments.map(() => 0);
    const r = new Renderer(c, { only: [spec.index], dry: true, gainOverride, lengthSamples: len, startSample });
    const L = new Float32Array(len), R = new Float32Array(len);
    r.render(L, R, len);
    // Undo the section-level automation offset: measurement is taken with lanes active,
    // so subtract the lane's level at the excerpt to normalise to "full section level".
    const lane = c.automation.find((a) => a.inst === spec.index && a.param === 'gain');
    let laneDb = 0;
    if (lane && lane.points.length) {
      const mid = startTick + (EXCERPT_SEC * ticksPerSec) / 2;
      const pts = lane.points;
      let v = pts[0][1];
      for (let i = 0; i < pts.length; i++) { if (pts[i][0] <= mid) v = pts[i][1]; }
      laneDb = v;
    }
    const measured = gatedLoudness(L, R) - laneDb;
    const target = MOTIF_REF + spec.mixOffset;
    let peak = 0;
    for (let i = 0; i < len; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (a > peak) peak = a; }
    const peakDb = 20 * Math.log10(Math.max(peak, 1e-9)) - laneDb;
    let gainDb = Number.isFinite(measured) ? Math.max(-36, Math.min(30, target - measured)) : 0;
    // Very transient sources (clicks, ticks) can reach their loudness target only with
    // large peaks; cap each instrument's own peak contribution at PEAK_CAP dBFS.
    const capped = peakDb + gainDb > PEAK_CAP;
    if (capped) gainDb = PEAK_CAP - peakDb;
    results.push({ inst: spec.index, measuredLufs: Math.round(measured * 100) / 100, peakDbfs: Math.round(peakDb * 100) / 100, gainDb: Math.round(gainDb * 100) / 100, peakCapped: capped, excerptStartSec: startSample / SR });
    onProgress?.((spec.index + 1) / n);
  }
  return results;
}

/** Apply calibration to a composition (returns a new object; the original is untouched). */
export function applyCalibration(c: Composition, cal: CalibrationResult[]): Composition {
  const instruments = c.instruments.map((s) => ({ ...s, gainDb: cal.find((x) => x.inst === s.index)?.gainDb ?? s.gainDb }));
  // Estimate the dense-section premaster loudness from the role targets of the busiest section.
  let best = 0;
  for (const s of c.sections) {
    let p = 0;
    for (const si of s.instruments) {
      const spec = c.instruments[si.inst];
      p += Math.pow(10, (MOTIF_REF + spec.mixOffset + si.levelDb) / 10);
    }
    best = Math.max(best, p);
  }
  const est = 10 * Math.log10(Math.max(best, 1e-12)) + 1.5; // + effects returns
  const mixTrimDb = Math.round(Math.max(-12, Math.min(12, -20 - est)) * 100) / 100;
  return { ...c, instruments, mixTrimDb };
}
