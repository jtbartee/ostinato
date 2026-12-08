/**
 * Adaptive mastering.
 *
 * decideMastering(): reads the premaster analysis and decides, with reasons,
 * which processing is needed. Nothing is applied by default: DC removal,
 * subsonic filtering, corrective EQ and bus compression are only enabled when
 * a measurement calls for them; the loudness target adapts to the music's
 * density and dynamics, and is lowered rather than forcing heavy limiting.
 *
 * MasterChain: the per-sample processor (DC blocker → HPF → EQ → compressor →
 * gain → true-peak limiter → TPDF dither to 24-bit).
 */
import { Biquad } from '../dsp/filters.ts';
import type { AnalysisReport } from './analysis.ts';
import { BAND_CENTERS } from './analysis.ts';
import { kWeightingCoefs } from './loudness.ts';
import { TruePeakLimiter } from './limiter.ts';
import type { Rng } from '../engine/rng.ts';
import type { MusicalDNA } from '../engine/types.ts';

export const TP_CEILING_DBTP = -1.0;
/** Limiter ceiling, slightly under the delivery ceiling to absorb interpolation error and dither. */
export const LIMITER_CEILING_DB = -1.25;

export interface EqMove { type: 'lowshelf' | 'peak' | 'highshelf' | 'highpass'; freq: number; q: number; gainDb: number; reason: string }

export interface MasteringDecision {
  targetLufs: number;
  targetReason: string;
  gainDb: number;
  dcBlock: boolean;
  eq: EqMove[];
  compressor: null | { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number; kneeDb: number; reason: string };
  limiterCeilingDb: number;
  expectedLimiting: string;
  notes: string[];
}

const pct = (a: number[], p: number) => {
  if (!a.length) return -Infinity;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
};
const toDb = (x: number) => 20 * Math.log10(Math.max(x, 1e-12));

export function decideMastering(a: AnalysisReport, dna: MusicalDNA): MasteringDecision {
  const notes: string[] = [];
  // ── Target loudness: −14…−16 LUFS, quieter for sparse/gentle/very dynamic music.
  const energy = dna.mood.energy;
  const sparse = dna.grooveFamily === 'beatless' || dna.primaryEcosystem === 'weightless' || dna.rhythmicDensity < 0.3;
  let target = -14 - (1 - energy) * 1.6 - (sparse ? 0.8 : 0);
  if (a.lra > 12) target -= Math.min(1.5, (a.lra - 12) * 0.25);
  target = Math.max(-16, Math.min(-14, target));
  let targetReason = `energy ${energy.toFixed(2)}, LRA ${a.lra.toFixed(1)} LU${sparse ? ', sparse texture' : ''}`;

  // ── DC
  const dc = Math.max(Math.abs(a.dcOffset[0]), Math.abs(a.dcOffset[1]));
  const dcBlock = dc > 2e-4;
  if (dcBlock) notes.push(`DC offset ${dc.toExponential(1)} removed.`);

  // ── Corrective EQ from octave-band balance (only moves larger than ~1.5 dB).
  const b = Object.fromEntries(BAND_CENTERS.map((f, i) => [f, a.bandsDb[i]])) as Record<number, number>;
  const eq: EqMove[] = [];
  const mid = (b[500] + b[1000] + b[2000]) / 3;
  const sub = b[31.5], low = (b[63] + b[125]) / 2;
  if (sub > low - 3) eq.push({ type: 'highpass', freq: 24, q: 0.7, gainDb: 0, reason: `sub-bass (31 Hz band) ${(sub - low).toFixed(1)} dB vs low band` });
  const lowExcess = low - mid;
  if (lowExcess > 11) eq.push({ type: 'lowshelf', freq: 110, q: 0.7, gainDb: -Math.min(2.5, (lowExcess - 11) * 0.5), reason: `low end ${lowExcess.toFixed(1)} dB above mids` });
  else if (lowExcess < -1) eq.push({ type: 'lowshelf', freq: 110, q: 0.7, gainDb: Math.min(1.5, (-1 - lowExcess) * 0.4 + 0.5), reason: `thin low end (${lowExcess.toFixed(1)} dB vs mids)` });
  const mud = b[250] - (b[125] + b[1000]) / 2;
  if (mud > 3) eq.push({ type: 'peak', freq: 300, q: 0.9, gainDb: -Math.min(2, (mud - 3) * 0.5 + 0.5), reason: `low-mid build-up ${mud.toFixed(1)} dB` });
  const harsh = b[4000] - b[1000];
  if (harsh > -3) eq.push({ type: 'peak', freq: 3600, q: 1.0, gainDb: -Math.min(2, (harsh + 3) * 0.5 + 0.5), reason: `upper-mid emphasis ${harsh.toFixed(1)} dB vs 1 kHz` });
  const air = b[8000] - b[1000];
  if (air < -22) eq.push({ type: 'highshelf', freq: 9000, q: 0.7, gainDb: Math.min(1.5, (-22 - air) * 0.25), reason: `dull top end (8 kHz ${air.toFixed(1)} dB vs 1 kHz)` });
  else if (air > -7) eq.push({ type: 'highshelf', freq: 9000, q: 0.7, gainDb: -Math.min(1.5, (air + 7) * 0.4), reason: `bright top end (8 kHz ${air.toFixed(1)} dB vs 1 kHz)` });

  // ── Loudness effect of the corrective EQ, estimated from the measured octave-band
  // energies weighted by the K-filter: ΔL = 10·log10(Σ E_b·K_b·|H(f_b)|² / Σ E_b·K_b).
  let eqLoudnessDb = 0;
  if (eq.length) {
    const kw = kWeightingCoefs(48000);
    const k1 = new Biquad().setCoefs(kw.b1[0], kw.b1[1], kw.b1[2], kw.a1[1], kw.a1[2]);
    const k2 = new Biquad().setCoefs(kw.b2[0], kw.b2[1], kw.b2[2], kw.a2[1], kw.a2[2]);
    const fs = eq.map((m) => m.type === 'highpass' ? new Biquad('highpass', m.freq, m.q, 0) : new Biquad(m.type, m.freq, m.q, m.gainDb));
    let num = 0, den = 0;
    BAND_CENTERS.forEach((f, i) => {
      const e = Math.pow(10, a.bandsDb[i] / 10) * (k1.magnitude(f) * k2.magnitude(f)) ** 2;
      const h = fs.reduce((acc, b) => acc * b.magnitude(f), 1);
      num += e * h * h; den += e;
    });
    eqLoudnessDb = den > 0 ? 10 * Math.log10(num / den) : 0;
    if (Math.abs(eqLoudnessDb) > 0.05) notes.push(`Corrective EQ changes loudness by an estimated ${eqLoudnessDb.toFixed(2)} dB; gain compensates.`);
  }

  // ── Gain / limiter planning from the 100 ms peak envelope.
  const envDb = a.peakEnvelope.filter((x) => x > 1e-5).map(toDb);
  const tpExtra = Math.max(0, a.truePeakDbtp - a.samplePeakDbfs); // inter-sample allowance
  const plan = (t: number) => {
    const g = t - a.integratedLufs - eqLoudnessDb;
    const over = envDb.map((x) => x + g + tpExtra - LIMITER_CEILING_DB);
    return { g, p99: pct(over, 0.99), p999: pct(over, 0.999), max: Math.max(-Infinity, ...over) };
  };
  let compressor: MasteringDecision['compressor'] = null;
  let pl = plan(target);
  // Heavy limiting would be needed: first try gentle compression (only for dynamic material).
  if ((pl.p99 > 3 || pl.max > 6) && a.crestDb > 13 && !sparse) {
    compressor = { thresholdDb: Math.round((pct(envDb, 0.9) - 6) * 10) / 10, ratio: 1.6, attackMs: 30, releaseMs: 250, kneeDb: 6, reason: `crest factor ${a.crestDb.toFixed(1)} dB and peaks would need >3 dB limiting` };
    // Assume ~1.5 dB of peak control from the compressor when planning.
    envDb.forEach((x, i) => { envDb[i] = x - 1.5 * Math.max(0, Math.min(1, (x - compressor!.thresholdDb) / 6)); });
    pl = plan(target);
  }
  // Then stay quieter rather than crush the dynamics.
  while ((pl.p99 > 3 || pl.p999 > 5) && target > -18) {
    target -= 0.5;
    pl = plan(target);
  }
  if (target < -16) targetReason += `; lowered to keep limiting gentle`;
  const expectedLimiting = pl.max <= 0 ? 'limiter idle (safety only)' : `peaks up to ${pl.max.toFixed(1)} dB over ceiling; 99th percentile ${Math.max(0, pl.p99).toFixed(1)} dB`;
  return {
    targetLufs: Math.round(target * 10) / 10,
    targetReason,
    gainDb: pl.g,
    dcBlock,
    eq,
    compressor,
    limiterCeilingDb: LIMITER_CEILING_DB,
    expectedLimiting,
    notes,
  };
}

/** Feed-forward RMS compressor (linked stereo), soft knee. */
class Compressor {
  private env = 0;
  private aC: number; private rC: number; private gC: number;
  private gs = 1;
  private th: number; private ratio: number; private knee: number;
  grMaxDb = 0;
  constructor(sr: number, p: NonNullable<MasteringDecision['compressor']>) {
    this.aC = 1 - Math.exp(-1 / ((p.attackMs / 1000) * sr));
    this.rC = 1 - Math.exp(-1 / ((p.releaseMs / 1000) * sr));
    this.gC = 1 - Math.exp(-1 / (0.005 * sr));
    this.th = p.thresholdDb; this.ratio = p.ratio; this.knee = p.kneeDb;
  }
  /** Update the detector (every sample). */
  track(l: number, r: number): void {
    const x = (l * l + r * r) * 0.5;
    this.env += (x - this.env) * (x > this.env ? this.aC : this.rC);
  }
  /** Gain computer; call every `step` samples (smoothing compensates). */
  gain(step: number): number {
    const lv = 10 * Math.log10(this.env + 1e-20) + 3.01; // RMS → peak-equivalent for sines
    const o = lv - this.th;
    let gr = 0;
    if (o > this.knee / 2) gr = o * (1 - 1 / this.ratio);
    else if (o > -this.knee / 2) { const z = o + this.knee / 2; gr = ((1 - 1 / this.ratio) * z * z) / (2 * this.knee); }
    if (gr > this.grMaxDb) this.grMaxDb = gr;
    const g = Math.pow(10, -gr / 20);
    this.gs += (g - this.gs) * (1 - Math.pow(1 - this.gC, step));
    return this.gs;
  }
}

export class MasterChain {
  readonly latency: number;
  private dcL = 0; private dcR = 0; private dcX1L = 0; private dcX1R = 0; private dcR0: number;
  private dc: boolean;
  private eqL: Biquad[] = []; private eqR: Biquad[] = [];
  private comp: Compressor | null;
  private gain: number;
  readonly limiter: TruePeakLimiter;
  private rng: Rng;
  private tmp = new Float64Array(2);
  private compCounter = 0;
  private cg = 1;
  constructor(sr: number, d: MasteringDecision, gainDb: number, rng: Rng) {
    this.dc = d.dcBlock;
    this.dcR0 = 1 - (2 * Math.PI * 5) / sr;
    for (const m of d.eq) {
      if (m.type === 'highpass') { this.eqL.push(new Biquad('highpass', m.freq, m.q, 0, sr)); this.eqR.push(new Biquad('highpass', m.freq, m.q, 0, sr)); }
      else { this.eqL.push(new Biquad(m.type, m.freq, m.q, m.gainDb, sr)); this.eqR.push(new Biquad(m.type, m.freq, m.q, m.gainDb, sr)); }
    }
    this.comp = d.compressor ? new Compressor(sr, d.compressor) : null;
    this.gain = Math.pow(10, gainDb / 20);
    this.limiter = new TruePeakLimiter(sr, d.limiterCeilingDb);
    this.latency = this.limiter.latency;
    this.rng = rng;
  }
  get compressorMaxGrDb(): number { return this.comp?.grMaxDb ?? 0; }
  /** Process one stereo sample to float (pre-dither). */
  process(l: number, r: number, out: Float64Array): void {
    if (this.dc) {
      const yl = l - this.dcX1L + this.dcR0 * this.dcL; this.dcX1L = l; this.dcL = yl; l = yl;
      const yr = r - this.dcX1R + this.dcR0 * this.dcR; this.dcX1R = r; this.dcR = yr; r = yr;
    }
    for (let k = 0; k < this.eqL.length; k++) { l = this.eqL[k].process(l); r = this.eqR[k].process(r); }
    if (this.comp) {
      // Gain computer at full rate, its log/pow maths every 4th sample (smoothed anyway).
      this.comp.track(l, r);
      if ((this.compCounter++ & 3) === 0) this.cg = this.comp.gain(4);
      l *= this.cg; r *= this.cg;
    }
    this.limiter.process(l * this.gain, r * this.gain, this.tmp);
    out[0] = this.tmp[0]; out[1] = this.tmp[1];
  }
  /** TPDF dither (±1 LSB triangular) and quantise to signed 24-bit. */
  quantize(x: number): number {
    const d = this.rng.next() - this.rng.next();
    let q = Math.round(x * 8388608 + d);
    if (q > 8388607) q = 8388607; else if (q < -8388608) q = -8388608;
    return q;
  }
}
