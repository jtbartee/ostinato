/**
 * Streaming audio analysis used before mastering (premaster) and after it
 * (verification of the decoded export). Every figure reported to the user
 * comes from one of these measurements.
 */
import { LoudnessMeter, TruePeakMeter } from './loudness.ts';
import { Biquad } from '../dsp/filters.ts';

export const BAND_CENTERS = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export interface AnalysisReport {
  samples: number;
  durationSec: number;
  integratedLufs: number;
  maxShortTermLufs: number;
  maxMomentaryLufs: number;
  lra: number;
  truePeakDbtp: number;
  samplePeakDbfs: number;
  rmsDbfs: number;
  crestDb: number;
  dcOffset: [number, number];
  balanceDb: number;
  correlation: number;
  sideToMidDb: number;
  /** Energy per octave band (dB, relative to the loudest band). */
  bandsDb: number[];
  clippedSamples: number;
  invalidSamples: number;
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  /** Short-term loudness series (one value per second) for display. */
  shortTermSeries: number[];
  /** Peak envelope (per 100 ms, linear max of |L|,|R|) for display and limiter planning. */
  peakEnvelope: number[];
}

export class Analyzer {
  readonly fs: number;
  private lm: LoudnessMeter;
  private tp: TruePeakMeter;
  private n = 0;
  private sumL = 0; private sumR = 0;
  private sqL = 0; private sqR = 0; private lr = 0;
  private mid = 0; private side = 0;
  private clipped = 0; invalid = 0;
  private bands: Biquad[];
  private bandE: Float64Array;
  private bandDecim = 0;
  private envBlock: number;
  private envAcc = 0; private envCnt = 0;
  readonly peakEnv: number[] = [];
  private firstSound = -1; private lastSound = -1;
  private readonly withTruePeak: boolean;
  constructor(fs: number, opts: { truePeak?: boolean } = {}) {
    this.fs = fs;
    this.lm = new LoudnessMeter(fs);
    this.tp = new TruePeakMeter();
    this.withTruePeak = opts.truePeak !== false;
    this.bands = BAND_CENTERS.map((f) => new Biquad('bandpass', Math.min(f, fs * 0.45), 1.41));
    this.bandE = new Float64Array(BAND_CENTERS.length);
    this.envBlock = Math.round(fs * 0.1);
  }
  push(L: ArrayLike<number>, R: ArrayLike<number>, n: number, off = 0): void {
    this.lm.push(L, R, n, off);
    if (this.withTruePeak) this.tp.push(L, R, n, off);
    const silence = 0.00003; // ≈ −90 dBFS
    for (let i = 0; i < n; i++) {
      const l = L[off + i], r = R[off + i];
      if (!Number.isFinite(l) || !Number.isFinite(r)) { this.invalid++; continue; }
      this.sumL += l; this.sumR += r;
      this.sqL += l * l; this.sqR += r * r; this.lr += l * r;
      const m = (l + r) * 0.5, s = (l - r) * 0.5;
      this.mid += m * m; this.side += s * s;
      const al = Math.abs(l), ar = Math.abs(r);
      if (al >= 0.99997 || ar >= 0.99997) this.clipped++;
      const a = al > ar ? al : ar;
      if (a > silence) { if (this.firstSound < 0) this.firstSound = this.n + i; this.lastSound = this.n + i; }
      if (a > this.envAcc) this.envAcc = a;
      if (++this.envCnt === this.envBlock) { this.peakEnv.push(this.envAcc); this.envAcc = 0; this.envCnt = 0; }
    }
    // Octave-band energy of the mid signal (filters run continuously; energy accumulated
    // on one 256-sample block in four — a statistical estimate that keeps cost low).
    for (let i = 0; i < n; i++) {
      const m = (L[off + i] + R[off + i]) * 0.5;
      const on = (this.bandDecim & 1023) < 256;
      this.bandDecim++;
      const bands = this.bands;
      for (let b = 0; b < bands.length; b++) {
        const y = bands[b].process(m);
        if (on) this.bandE[b] += y * y;
      }
    }
    this.n += n;
  }
  report(): AnalysisReport {
    const n = Math.max(1, this.n);
    const rms = Math.sqrt((this.sqL + this.sqR) / (2 * n));
    const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-12));
    const peak = this.tp.samplePeak;
    const maxBand = Math.max(...this.bandE, 1e-20);
    const st = this.lm.shortTerm();
    const series: number[] = [];
    for (let i = 0; i < st.length; i += 10) series.push(Math.round(st[i] * 10) / 10);
    const env = this.peakEnv.slice();
    if (this.envCnt > 0) env.push(this.envAcc);
    return {
      samples: this.n,
      durationSec: this.n / this.fs,
      integratedLufs: this.lm.integrated(),
      maxShortTermLufs: this.lm.maxShortTerm(),
      maxMomentaryLufs: this.lm.maxMomentary(),
      lra: this.lm.lra(),
      truePeakDbtp: this.withTruePeak ? this.tp.dbtp : db(peak),
      samplePeakDbfs: this.withTruePeak ? this.tp.dbfs : NaN,
      rmsDbfs: db(rms),
      crestDb: this.withTruePeak ? this.tp.dbfs - db(rms) : NaN,
      dcOffset: [this.sumL / n, this.sumR / n],
      balanceDb: 10 * Math.log10(Math.max(this.sqL, 1e-20) / Math.max(this.sqR, 1e-20)),
      correlation: this.lr / Math.sqrt(Math.max(this.sqL * this.sqR, 1e-30)),
      sideToMidDb: 10 * Math.log10(Math.max(this.side, 1e-20) / Math.max(this.mid, 1e-20)),
      bandsDb: Array.from(this.bandE, (e) => 10 * Math.log10(Math.max(e, 1e-20) / maxBand)),
      clippedSamples: this.clipped,
      invalidSamples: this.invalid,
      leadingSilenceSec: this.firstSound < 0 ? this.n / this.fs : this.firstSound / this.fs,
      trailingSilenceSec: this.lastSound < 0 ? this.n / this.fs : (this.n - 1 - this.lastSound) / this.fs,
      shortTermSeries: series,
      peakEnvelope: env,
    };
  }
}
