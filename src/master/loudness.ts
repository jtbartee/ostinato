/**
 * ITU-R BS.1770-4 loudness, EBU Tech 3342 loudness range, and oversampled true peak.
 *
 * K-weighting coefficients are derived for any sample rate from the analogue
 * prototypes (as in libebur128); at 48 kHz they match the published table:
 *   stage 1 b = [1.53512485958697, −2.69169618940638, 1.19839281085285]
 *           a = [1, −1.69065929318241, 0.73248077421585]
 *   stage 2 b = [1, −2, 1], a = [1, −1.99004745483398, 0.99007225036621]
 *
 * Integrated loudness: 400 ms blocks with 75 % overlap (computed from 100 ms
 * sub-blocks), absolute gate −70 LUFS, relative gate −10 LU.
 * Short-term: 3 s window; momentary: 400 ms. LRA: short-term values (gated at
 * −70 abs and −20 LU rel), 10th–95th percentile spread.
 * True peak: 4× polyphase windowed-sinc interpolation (BS.1770-4 Annex 2 style).
 */

export function kWeightingCoefs(fs: number): { b1: number[]; a1: number[]; b2: number[]; a2: number[] } {
  // Stage 1: high-shelf (head effect)
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const b1 = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0];
  const a1 = [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  // Stage 2: RLB high-pass
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / fs);
  a0 = 1 + K / Q + K * K;
  const b2 = [1, -2, 1];
  const a2 = [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  return { b1, a1, b2, a2 };
}

/** Streaming K-weighting filter for one channel (direct form I in double precision). */
export class KFilter {
  private c: ReturnType<typeof kWeightingCoefs>;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private u1 = 0; private u2 = 0; private z1 = 0; private z2 = 0;
  constructor(fs: number) { this.c = kWeightingCoefs(fs); }
  process(x: number): number {
    const { b1, a1, b2, a2 } = this.c;
    const y = b1[0] * x + b1[1] * this.x1 + b1[2] * this.x2 - a1[1] * this.y1 - a1[2] * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    const z = b2[0] * y + b2[1] * this.u1 + b2[2] * this.u2 - a2[1] * this.z1 - a2[2] * this.z2;
    this.u2 = this.u1; this.u1 = y; this.z2 = this.z1; this.z1 = z;
    return z;
  }
}

const LUFS = (ms: number) => -0.691 + 10 * Math.log10(Math.max(ms, 1e-20));

/**
 * Incremental loudness meter. Feed stereo audio in any chunk sizes; read
 * integrated / short-term / momentary / LRA at the end (or any time).
 */
export class LoudnessMeter {
  private kl: KFilter; private kr: KFilter;
  private sub: number;
  private acc = 0;
  private cnt = 0;
  /** Mean-square (L+R summed, channel weights 1) per 100 ms sub-block. */
  readonly subBlocks: number[] = [];
  readonly fs: number;
  constructor(fs: number) {
    this.fs = fs;
    this.kl = new KFilter(fs); this.kr = new KFilter(fs);
    this.sub = Math.round(fs * 0.1);
  }
  push(L: ArrayLike<number>, R: ArrayLike<number>, n: number, off = 0): void {
    for (let i = 0; i < n; i++) {
      const a = this.kl.process(L[off + i]), b = this.kr.process(R[off + i]);
      this.acc += a * a + b * b;
      if (++this.cnt === this.sub) { this.subBlocks.push(this.acc / this.sub); this.acc = 0; this.cnt = 0; }
    }
  }
  /** Mean-square energies of sliding windows of `w` sub-blocks, hop 1 sub-block. */
  windows(w: number): number[] {
    const s = this.subBlocks, out: number[] = [];
    let sum = 0;
    for (let i = 0; i < s.length; i++) {
      sum += s[i];
      if (i >= w) sum -= s[i - w];
      if (i >= w - 1) out.push(Math.max(0, sum / w));
    }
    return out;
  }
  /** Gated integrated loudness (LUFS), or −Infinity if silent. */
  integrated(): number {
    const blocks = this.windows(4); // 400 ms, 75 % overlap
    const abs = blocks.filter((z) => LUFS(z) > -70);
    if (!abs.length) return -Infinity;
    const rel = LUFS(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const g = abs.filter((z) => LUFS(z) > rel);
    if (!g.length) return -Infinity;
    return LUFS(g.reduce((a, b) => a + b, 0) / g.length);
  }
  shortTerm(): number[] { return this.windows(30).map(LUFS); }
  momentary(): number[] { return this.windows(4).map(LUFS); }
  maxShortTerm(): number { return Math.max(-Infinity, ...this.shortTerm()); }
  maxMomentary(): number { return Math.max(-Infinity, ...this.momentary()); }
  /** EBU Tech 3342 loudness range (LU). */
  lra(): number {
    const st = this.windows(30).filter((z) => LUFS(z) > -70);
    if (st.length < 2) return 0;
    const rel = LUFS(st.reduce((a, b) => a + b, 0) / st.length) - 20;
    const v = st.map(LUFS).filter((x) => x > rel).sort((a, b) => a - b);
    if (v.length < 2) return 0;
    const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))];
    return q(0.95) - q(0.1);
  }
}

/**
 * 4× oversampling true-peak meter: 48-tap windowed-sinc polyphase interpolator
 * (12 taps per phase). Only phases 1–3 are computed; phase 0 is the sample itself.
 */
export class TruePeakMeter {
  private static taps: Float64Array[] | null = null;
  private hl = new Float64Array(12); private hr = new Float64Array(12);
  private pos = 0;
  peak = 0;
  samplePeak = 0;
  private static phases(): Float64Array[] {
    if (TruePeakMeter.taps) return TruePeakMeter.taps;
    // Phase p, tap k samples the prototype at offset (4k + p − 24)/4 input samples.
    const out: Float64Array[] = [];
    for (let p = 0; p < 4; p++) {
      const t = new Float64Array(12);
      for (let k = 0; k < 12; k++) {
        const n = 4 * k + p - 24;
        const x = n / 4;
        const sinc = n === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const u = n / 24;
        const w = 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
        t[k] = sinc * w;
      }
      const s = t.reduce((a, b) => a + b, 0);
      for (let k = 0; k < 12; k++) t[k] /= s;
      out.push(t);
    }
    TruePeakMeter.taps = out;
    return out;
  }
  constructor() { TruePeakMeter.phases(); }
  push(L: ArrayLike<number>, R: ArrayLike<number>, n: number, off = 0): void {
    const ph = TruePeakMeter.taps!;
    const hl = this.hl, hr = this.hr;
    let pk = this.peak, sp = this.samplePeak;
    for (let i = 0; i < n; i++) {
      const l = L[off + i], r = R[off + i];
      // shift history (12 taps)
      for (let k = 11; k > 0; k--) { hl[k] = hl[k - 1]; hr[k] = hr[k - 1]; }
      hl[0] = l; hr[0] = r;
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      if (al > sp) sp = al;
      if (ar > sp) sp = ar;
      // Cheap skip: inter-sample peaks cannot exceed ~1.6× the local sample peak envelope.
      let local = 0;
      for (let k = 3; k < 9; k++) { const a = Math.abs(hl[k]), b = Math.abs(hr[k]); if (a > local) local = a; if (b > local) local = b; }
      if (local * 1.7 < pk) continue;
      for (let p = 1; p < 4; p++) {
        const t = ph[p];
        let yl = 0, yr = 0;
        for (let k = 0; k < 12; k++) { yl += t[k] * hl[11 - k]; yr += t[k] * hr[11 - k]; }
        if (yl < 0) yl = -yl; if (yr < 0) yr = -yr;
        if (yl > pk) pk = yl;
        if (yr > pk) pk = yr;
      }
      if (sp > pk) pk = sp;
    }
    this.peak = Math.max(pk, sp);
    this.samplePeak = sp;
    this.pos += n;
  }
  get dbtp(): number { return 20 * Math.log10(Math.max(this.peak, 1e-12)); }
  get dbfs(): number { return 20 * Math.log10(Math.max(this.samplePeak, 1e-12)); }
}
