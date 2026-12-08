/**
 * Lookahead true-peak limiter.
 *
 * Detector: per-sample maximum of |L|, |R| and their 4× interpolated
 * inter-sample values (same polyphase kernel as the true-peak meter).
 * Gain path: required gain → sliding minimum over W+1 samples → exponential
 * release → W-sample moving average. Because every value inside the averaging
 * window is ≤ the gain required by the sample being output, the output can never
 * exceed the ceiling (up to interpolation-kernel accuracy), and the attack is a
 * smooth W-sample ramp rather than a step. Audio is delayed by W samples; the
 * caller flushes W samples at the end so the output stays aligned.
 */
import { TruePeakMeter } from './loudness.ts';

export class TruePeakLimiter {
  readonly W: number;
  private ceiling: number;
  private relC: number;
  private dl: Float64Array; private dr: Float64Array; private dpos = 0;
  private hl = new Float64Array(12); private hr = new Float64Array(12);
  // sliding-min deque over gains
  private qv: Float64Array; private qi: Int32Array; private qh = 0; private qt = 0;
  private box: Float64Array; private bpos = 0; private bsum: number;
  private env = 1;
  private t = 0;
  private taps: Float64Array[];
  /** Largest gain reduction applied (dB, positive). */
  maxReductionDb = 0;
  /** Samples where reduction exceeded 1 dB. */
  samplesOver1dB = 0;
  constructor(sr: number, ceilingDb: number, lookaheadMs = 2.5, releaseMs = 160) {
    this.W = Math.max(8, Math.round((lookaheadMs / 1000) * sr));
    this.ceiling = Math.pow(10, ceilingDb / 20);
    this.relC = 1 - Math.exp(-1 / ((releaseMs / 1000) * sr));
    this.dl = new Float64Array(this.W + 5); this.dr = new Float64Array(this.W + 5);
    const cap = this.W + 2;
    this.qv = new Float64Array(cap * 4); this.qi = new Int32Array(cap * 4);
    this.box = new Float64Array(this.W).fill(1);
    this.bsum = this.W;
    new TruePeakMeter();
    // Access the shared kernel through a meter instance (static, built once).
    this.taps = (TruePeakMeter as unknown as { taps: Float64Array[] }).taps;
  }
  private detect(l: number, r: number): number {
    const hl = this.hl, hr = this.hr;
    for (let k = 11; k > 0; k--) { hl[k] = hl[k - 1]; hr[k] = hr[k - 1]; }
    hl[0] = l; hr[0] = r;
    // Peak around the interpolation centre (between taps 5 and 6).
    let p = Math.max(Math.abs(hl[5]), Math.abs(hr[5]), Math.abs(hl[6]), Math.abs(hr[6]));
    if (p > this.ceiling * 0.55) {
      for (let ph = 1; ph < 4; ph++) {
        const t = this.taps[ph];
        let yl = 0, yr = 0;
        for (let k = 0; k < 12; k++) { yl += t[k] * hl[11 - k]; yr += t[k] * hr[11 - k]; }
        const a = Math.max(Math.abs(yl), Math.abs(yr));
        if (a > p) p = a;
      }
    }
    return p;
  }
  /** Process one stereo sample; returns delayed, limited output via out tuple. */
  process(l: number, r: number, out: Float64Array): void {
    const p = this.detect(l, r);
    const req = p > this.ceiling ? this.ceiling / p : 1;
    const t = this.t++;
    // push into monotonic deque (keep increasing values)
    while (this.qt > this.qh && this.qv[(this.qt - 1) % this.qv.length] >= req) this.qt--;
    this.qv[this.qt % this.qv.length] = req; this.qi[this.qt % this.qv.length] = t; this.qt++;
    while (this.qi[this.qh % this.qv.length] <= t - (this.W + 1)) this.qh++;
    const m = this.qv[this.qh % this.qv.length];
    this.env = Math.min(m, this.env + (1 - this.env) * this.relC);
    this.bsum += this.env - this.box[this.bpos];
    this.box[this.bpos] = this.env;
    this.bpos = this.bpos + 1 === this.W ? 0 : this.bpos + 1;
    const g = Math.min(1, this.bsum / this.W);
    // g[t] is bounded by req[t−W] and req[t−W+1], which cover x[t−W−6 … t−W−4]
    // (detector centre lags 5–6 samples), so the audio is delayed by W + 5.
    const D = this.W + 5;
    const idx = this.dpos;
    const ol = this.dl[idx], or = this.dr[idx];
    this.dl[idx] = l; this.dr[idx] = r;
    this.dpos = idx + 1 === D ? 0 : idx + 1;
    out[0] = ol * g; out[1] = or * g;
    if (g < 0.99999) {
      const db = -20 * Math.log10(g);
      if (db > this.maxReductionDb) this.maxReductionDb = db;
      if (db > 1) this.samplesOver1dB++;
    }
  }
  /** Total latency in samples (audio delay + detector centre offset). */
  get latency(): number { return this.W + 5; }
}
