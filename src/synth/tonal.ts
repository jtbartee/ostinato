/**
 * Pitched voice algorithms.
 *
 * Subtractive  — polyBLEP saw/pulse + polyBLAMP triangle + table sine/sub, TPT SVF,
 *                ADAA saturation, filter & amp envelopes, vibrato, drift, PWM, glide.
 * FM           — two-operator FM with feedback, decaying index, optional "tine" partial;
 *                index is capped per note so the strongest sidebands stay below ~16 kHz.
 * Additive     — up to eight (optionally stretched) partials with per-partial decay and shimmer.
 * Modal        — mallet-excited bank of tuned two-pole resonators (bars, tines, kalimba).
 * Karplus      — plucked string: fractional-delay waveguide with allpass tuning.
 * Breath       — sine partials plus noise band-passed around the fundamental, attack chiff.
 * Formant      — glottal-ish source through three morphing vowel formants.
 * Grain        — single windowed tone grain.
 * NoiseBed     — tape hiss and crackle bed.
 *
 * All voices render at the native rate. Harmonic content that would exceed
 * Nyquist is either band-limited (BLEP/BLAMP), omitted (additive/modal partials),
 * or capped (FM index).
 */
import { SR, INV_SR, sin1, polyBlep, polyBlamp, SoftSat, Drift, clamp } from '../dsp/core.ts';
import { Svf, OnePole } from '../dsp/filters.ts';
import { Adsr } from '../dsp/envelope.ts';
import { Voice, type NoteOn } from './voice.ts';
import { FastNoise } from './noise.ts';
import type { Rng } from '../engine/rng.ts';

type Patch = Record<string, number>;
const P = (p: Patch, k: string, d = 0) => (Number.isFinite(p[k]) ? p[k] : d);
const cents = (c: number) => Math.pow(2, c / 1200);
const CTRL = 16;

/** Velocity → amplitude (gentle curve, never fully silent). */
export function velAmp(v: number): number { return 0.18 + 0.82 * Math.pow(clamp(v, 0, 1), 1.4); }

/** Shared pitch modulation (vibrato with delayed onset, slow drift, glide). */
class PitchMod {
  logF = 0;
  private target = 0;
  private glideC = 1;
  private vibPh = 0;
  private t = 0;
  private drift: Drift;
  private driftCents: number; private vibRate: number; private vibDepth: number; private vibDelay: number;
  constructor(rng: Rng, driftCents: number, vibRate: number, vibDepth: number, vibDelay: number) {
    this.driftCents = driftCents; this.vibRate = vibRate; this.vibDepth = vibDepth; this.vibDelay = vibDelay;
    this.drift = new Drift(0.35 + rng.next() * 0.4, () => rng.bi());
    this.vibPh = rng.next();
  }
  note(freq: number, glideSec: number, legato: boolean): void {
    this.target = Math.log(freq);
    if (legato && glideSec > 0.001) this.glideC = 1 - Math.exp(-CTRL / (glideSec * SR / 2.5));
    else { this.glideC = 1; this.logF = this.target; }
    if (!legato) this.t = 0;
  }
  /** Advance one control period; returns the instantaneous frequency. */
  step(): number {
    this.logF += (this.target - this.logF) * this.glideC;
    this.t += CTRL;
    let c = this.drift.step(CTRL) * this.driftCents;
    if (this.vibDepth > 0) {
      const ts = this.t * INV_SR - this.vibDelay;
      if (ts > 0) {
        this.vibPh += (this.vibRate * CTRL) / SR;
        if (this.vibPh >= 1) this.vibPh -= 1;
        c += sin1(this.vibPh) * this.vibDepth * Math.min(1, ts / 0.35);
      }
    }
    return Math.exp(this.logF) * cents(c);
  }
  get seconds(): number { return this.t * INV_SR; }
}

// ── Subtractive ───────────────────────────────────────────────────────────
export class SubtractiveVoice extends Voice {
  private ph1 = 0; private ph2 = 0; private phSub = 0; private phLfo = 0; private phPwm = 0;
  private inc1 = 0; private inc2 = 0;
  private pw = 0.5;
  private amp = new Adsr();
  private fenv = new Adsr();
  private svf = new Svf();
  private sat: SoftSat;
  private pm: PitchMod;
  private noise: FastNoise;
  private ctr = 0;
  private va = 1;
  private velCut = 1;
  private wS: number; private wP: number; private wT: number; private wSine: number; private wSub: number; private wN: number;
  private detuneR: number; private two: boolean;
  private q: number; private drive: number; private driveG: number;
  private p: Patch;
  private brightMul = 1;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.wS = P(p, 'saw'); this.wP = P(p, 'pulse'); this.wT = P(p, 'tri'); this.wSine = P(p, 'sine'); this.wSub = P(p, 'sub'); this.wN = P(p, 'noise');
    const det = P(p, 'detune');
    this.detuneR = cents(det / 2);
    this.two = det > 0.3 && this.wS + this.wP + this.wT > 0;
    this.q = 0.62 + P(p, 'reso') * 3.2;
    this.drive = P(p, 'drive');
    this.driveG = 1 + this.drive * 2.5;
    this.sat = new SoftSat(0.08);
    this.pm = new PitchMod(rng, P(p, 'drift'), P(p, 'vibRate'), P(p, 'vibDepth'), P(p, 'vibDelay'));
    this.noise = new FastNoise(rng.uint32());
    this.ph1 = rng.next(); this.ph2 = rng.next(); this.phLfo = rng.next(); this.phPwm = rng.next();
  }
  setBrightness(m: number): void { this.brightMul = m; }
  protected begin(n: NoteOn): void {
    const p = this.p;
    const legato = n.legato;
    this.pm.note(n.freq, n.glideSec || P(p, 'glide') / 1000, legato);
    this.amp.set(P(p, 'aA', 0.005), P(p, 'aD', 0.3), P(p, 'aS', 0.8), P(p, 'aR', 0.2), P(p, 'reverseEnv') > 0);
    this.fenv.set(P(p, 'fA', 0.005), P(p, 'fD', 0.3), P(p, 'fS', 0.5), P(p, 'aR', 0.2));
    this.amp.gateOn();
    this.fenv.gateOn();
    this.va = velAmp(n.vel);
    this.velCut = 0.55 + 0.45 * n.vel;
    this.ctr = 0;
  }
  protected noteOff(): void { this.amp.gateOff(); this.fenv.gateOff(); }
  kill(): void { this.amp.kill(); this.gated = false; }
  get level(): number { return this.amp.value; }
  private control(): void {
    const p = this.p;
    const f = this.pm.step();
    this.inc1 = (f * this.detuneR) * INV_SR;
    this.inc2 = (f / this.detuneR) * INV_SR;
    const pwmD = P(p, 'pwmDepth');
    if (pwmD > 0) { this.phPwm += (P(p, 'pwmRate') * CTRL) / SR; this.phPwm -= Math.floor(this.phPwm); }
    this.pw = clamp(P(p, 'pw', 0.5) + pwmD * sin1(this.phPwm), 0.06, 0.94);
    let cut = P(p, 'cutoff', 1000) * Math.pow(f / 261.63, P(p, 'keytrack')) + this.fenv.value * P(p, 'envAmt') * this.velCut;
    const lfoD = P(p, 'lfoDepth');
    if (lfoD > 0) { this.phLfo += (P(p, 'lfoRate') * CTRL) / SR; this.phLfo -= Math.floor(this.phLfo); cut *= 1 + lfoD * sin1(this.phLfo); }
    cut *= this.brightMul;
    this.svf.set(Math.min(cut, 16000, f * 40), this.q);
  }
  protected process(out: Float32Array, from: number, to: number): void {
    const wS = this.wS, wP = this.wP, wT = this.wT, wSine = this.wSine, wSub = this.wSub, wN = this.wN, two = this.two;
    for (let i = from; i < to; i++) {
      if ((this.ctr++ & (CTRL - 1)) === 0) this.control();
      const a = this.amp.next();
      this.fenv.next();
      let p = this.ph1, dt = this.inc1;
      let x = 0;
      if (wS > 0) x += wS * (2 * p - 1 - polyBlep(p, dt));
      if (wP > 0) { let q = p - this.pw; if (q < 0) q += 1; x += wP * ((p < this.pw ? 1 : -1) + polyBlep(p, dt) - polyBlep(q, dt) - (2 * this.pw - 1)); }
      if (wT > 0) { let h = p + 0.5; if (h >= 1) h -= 1; x += wT * (4 * Math.abs(p - 0.5) - 1 - 4 * dt * (polyBlamp(p, dt) - polyBlamp(h, dt))); }
      if (two) {
        const p2 = this.ph2, d2 = this.inc2;
        let y = 0;
        if (wS > 0) y += wS * (2 * p2 - 1 - polyBlep(p2, d2));
        if (wP > 0) { let q = p2 - this.pw; if (q < 0) q += 1; y += wP * ((p2 < this.pw ? 1 : -1) + polyBlep(p2, d2) - polyBlep(q, d2) - (2 * this.pw - 1)); }
        if (wT > 0) { let h = p2 + 0.5; if (h >= 1) h -= 1; y += wT * (4 * Math.abs(p2 - 0.5) - 1 - 4 * d2 * (polyBlamp(p2, d2) - polyBlamp(h, d2))); }
        x = (x + y) * 0.62;
        this.ph2 = p2 + d2; if (this.ph2 >= 1) this.ph2 -= 1;
      }
      if (wSine > 0) x += wSine * sin1(p);
      if (wSub > 0) { x += wSub * sin1(this.phSub); this.phSub += dt * 0.5; if (this.phSub >= 1) this.phSub -= 1; }
      if (wN > 0) x += wN * this.noise.white();
      p += dt; if (p >= 1) p -= 1;
      this.ph1 = p;
      let y = this.svf.process(x);
      if (this.drive > 0) y = this.sat.process(y * this.driveG) / this.driveG;
      out[i] = y * a * this.va;
    }
    if (this.amp.idle) { this.sounding = false; this.svf.reset(); this.sat.reset(); }
  }
}

// ── FM ────────────────────────────────────────────────────────────────────
export class FmVoice extends Voice {
  private phC = 0; private phM = 0; private phT = 0; private phTrem = 0;
  private incC = 0; private incM = 0; private incT = 0;
  private amp = new Adsr();
  private idxEnv = 1; private idxC = 1;
  private tineEnv = 0; private tineC = 1;
  private fbPrev = 0;
  private pm: PitchMod;
  private ctr = 0; private va = 1; private idx = 1; private maxIdx = 1;
  private trem = 1;
  private p: Patch;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.pm = new PitchMod(rng, P(p, 'drift'), P(p, 'vibRate'), P(p, 'vibDepth'), 0.25);
    this.phTrem = rng.next();
  }
  protected begin(n: NoteOn): void {
    const p = this.p;
    this.pm.note(n.freq, n.glideSec, n.legato);
    this.amp.set(P(p, 'aA', 0.003), P(p, 'aD', 1), P(p, 'aS', 0.2), P(p, 'aR', 0.3));
    this.amp.gateOn();
    const vt = P(p, 'velToIndex', 0.5);
    this.idx = P(p, 'index', 1) * (1 - vt + vt * n.vel);
    this.idxEnv = 1;
    this.idxC = Math.exp(-1 / (Math.max(0.02, P(p, 'indexDecay', 0.5)) * SR));
    const ratio = P(p, 'ratio', 1);
    this.maxIdx = Math.max(0, (16000 - n.freq) / (ratio * n.freq) - 1);
    const tr = P(p, 'tineRatio');
    this.tineEnv = tr > 0 && n.freq * tr < 17000 ? P(p, 'tineLevel') * (0.4 + 0.6 * n.vel) : 0;
    this.tineC = Math.exp(-1 / (Math.max(0.01, P(p, 'tineDecay', 0.1)) * SR));
    if (!n.legato) { this.phC = 0; this.phM = 0; this.phT = 0; this.fbPrev = 0; }
    this.va = velAmp(n.vel);
    this.ctr = 0;
  }
  protected noteOff(): void { this.amp.gateOff(); }
  kill(): void { this.amp.kill(); this.gated = false; }
  get level(): number { return this.amp.value; }
  protected process(out: Float32Array, from: number, to: number): void {
    const p = this.p;
    const ratio = P(p, 'ratio', 1), sus = P(p, 'indexSustain', 0.2), fb = P(p, 'feedback') * 0.5;
    const tremD = P(p, 'tremDepth'), tremR = P(p, 'tremRate'), tineRatio = P(p, 'tineRatio');
    for (let i = from; i < to; i++) {
      if ((this.ctr++ & (CTRL - 1)) === 0) {
        const f = this.pm.step();
        this.incC = f * INV_SR; this.incM = f * ratio * INV_SR; this.incT = f * tineRatio * INV_SR;
        if (tremD > 0) { this.phTrem += (tremR * CTRL) / SR; this.phTrem -= Math.floor(this.phTrem); this.trem = 1 - tremD * 0.5 * (1 + sin1(this.phTrem)); }
      }
      const a = this.amp.next();
      this.idxEnv *= this.idxC;
      const I = Math.min(this.maxIdx, this.idx * (sus + (1 - sus) * this.idxEnv));
      const m = sin1(this.phM + fb * this.fbPrev);
      this.fbPrev = m;
      let y = sin1(this.phC + (I * m) / (2 * Math.PI));
      if (this.tineEnv > 1e-5) { y += this.tineEnv * sin1(this.phT); this.tineEnv *= this.tineC; this.phT += this.incT; if (this.phT >= 1) this.phT -= Math.floor(this.phT); }
      this.phC += this.incC; if (this.phC >= 1) this.phC -= 1;
      this.phM += this.incM; if (this.phM >= 1) this.phM -= Math.floor(this.phM);
      out[i] = y * a * this.va * this.trem;
    }
    if (this.amp.idle) this.sounding = false;
  }
}

// ── Additive ──────────────────────────────────────────────────────────────
export class AdditiveVoice extends Voice {
  private n: number;
  // Each partial is a unit phasor (re, im) rotated by (cr, ci) per sample: cheaper than
  // table lookups, renormalised every control period so it never drifts in amplitude.
  private re = new Float64Array(9);
  private im = new Float64Array(9);
  private cr = new Float64Array(9);
  private ci = new Float64Array(9);
  private on = new Uint8Array(9);
  private a = new Float64Array(9);
  private dc = new Float64Array(9);
  private shPh = new Float64Array(9);
  private sh = new Float64Array(9);
  private amp = new Adsr();
  private pm: PitchMod;
  private noise: FastNoise;
  private hp = new OnePole(1200);
  private hammer = 0; private hammerC = 0;
  private ctr = 0;
  private norm: number;
  private p: Patch;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.n = Math.min(8, Math.max(1, Math.round(P(p, 'n', 6))));
    let s2 = P(p, 'sub') ** 2;
    for (let k = 1; k <= this.n; k++) s2 += P(p, `p${k}`) ** 2;
    this.norm = 1 / Math.sqrt(Math.max(0.2, s2));
    this.pm = new PitchMod(rng, P(p, 'drift'), 0, 0, 0);
    this.noise = new FastNoise(rng.uint32());
    for (let k = 0; k <= 8; k++) {
      const ph = rng.next() * 2 * Math.PI;
      this.re[k] = Math.cos(ph); this.im[k] = Math.sin(ph);
      this.shPh[k] = rng.next(); this.sh[k] = 1;
    }
  }
  protected begin(nn: NoteOn): void {
    const p = this.p;
    this.pm.note(nn.freq, nn.glideSec, nn.legato);
    const sustained = P(p, 'aS') >= 0.99;
    this.amp.set(P(p, 'aA', 0.005), 0.05, 1, P(p, 'aR', 0.5));
    this.amp.gateOn();
    const va = velAmp(nn.vel);
    const decay = P(p, 'decay', 2), tilt = P(p, 'tilt');
    for (let k = 1; k <= this.n; k++) {
      // Softer playing darkens the upper partials.
      const vb = Math.pow(0.55 + 0.45 * nn.vel, (k - 1) * 0.5);
      this.a[k] = P(p, `p${k}`) * va * vb * this.norm;
      // `decay` ≈ time for the fundamental to fall ~26 dB (τ = decay / 3).
      const tau = decay / 3 / (1 + tilt * (k - 1) * 0.6);
      this.dc[k] = sustained ? 1 : Math.exp(-1 / (Math.max(0.01, tau) * SR));
    }
    this.a[0] = P(p, 'sub') * va * this.norm;
    this.dc[0] = sustained ? 1 : Math.exp(-1 / ((decay / 3) * 1.3 * SR));
    this.hammer = P(p, 'hammer') * va;
    this.hammerC = Math.exp(-1 / (0.004 * SR));
    this.ctr = 0;
  }
  protected noteOff(): void { this.amp.gateOff(); }
  kill(): void { this.amp.kill(); this.gated = false; }
  get level(): number { return this.amp.value * (this.a[1] + this.a[0]); }
  private control(): void {
    const p = this.p;
    const f = this.pm.step();
    const st = P(p, 'stretch'), shR = P(p, 'shimmerRate'), shD = P(p, 'shimmerDepth');
    for (let k = 0; k <= this.n; k++) {
      const fk = k === 0 ? f * 0.5 : k * f * Math.sqrt(1 + st * k * k);
      const live = fk < 18000 && this.a[k] > 1e-7;
      this.on[k] = live ? 1 : 0;
      if (!live) continue;
      const w = 2 * Math.PI * fk * INV_SR;
      this.cr[k] = Math.cos(w); this.ci[k] = Math.sin(w);
      const m = (3 - (this.re[k] * this.re[k] + this.im[k] * this.im[k])) * 0.5;
      this.re[k] *= m; this.im[k] *= m;
      if (shD > 0 && k > 0) {
        this.shPh[k] += (shR * (1 + 0.37 * k) * CTRL) / SR; this.shPh[k] -= Math.floor(this.shPh[k]);
        this.sh[k] = 1 + shD * sin1(this.shPh[k]) * (k > 1 ? 1 : 0.3);
      }
    }
  }
  protected process(out: Float32Array, from: number, to: number): void {
    const n = this.n;
    const re = this.re, im = this.im, cr = this.cr, ci = this.ci, on = this.on, a = this.a, dc = this.dc, sh = this.sh;
    for (let i = from; i < to; i++) {
      if ((this.ctr++ & (CTRL - 1)) === 0) this.control();
      const env = this.amp.next();
      let y = 0;
      for (let k = 0; k <= n; k++) {
        if (on[k] === 0) continue;
        const r0 = re[k], i0 = im[k];
        y += a[k] * sh[k] * i0;
        re[k] = r0 * cr[k] - i0 * ci[k];
        im[k] = r0 * ci[k] + i0 * cr[k];
        a[k] *= dc[k];
      }
      if (this.hammer > 1e-5) { y += this.hp.hp(this.noise.white()) * this.hammer; this.hammer *= this.hammerC; }
      out[i] = y * env;
    }
    let mx = 0;
    for (let k = 0; k <= n; k++) if (on[k] && a[k] > mx) mx = a[k];
    if (this.amp.idle || mx * this.amp.value < 1e-4) { this.sounding = false; this.amp.value = 0; this.amp.stage = 0; }
  }
}

// ── Modal (mallet / bar / tine) ───────────────────────────────────────────
export class ModalVoice extends Voice {
  private y1 = new Float64Array(4);
  private y2 = new Float64Array(4);
  private b1 = new Float64Array(4);
  private b2 = new Float64Array(4);
  private g = new Float64Array(4);
  private nm = 0;
  private exc: Float64Array = new Float64Array(0);
  private excPos = 0;
  private noise: FastNoise;
  private noiseAmt = 0; private noiseEnv = 0; private noiseC = 0;
  private hp = new OnePole(2500);
  private env = new Adsr();
  private phTrem = 0;
  private ctr = 0;
  private p: Patch;
  private peak = 0;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.noise = new FastNoise(rng.uint32());
    this.phTrem = rng.next();
  }
  protected begin(n: NoteOn): void {
    const p = this.p;
    const ratios = [1, P(p, 'r2', 4), P(p, 'r3', 10), P(p, 'r4', 17)];
    const amps = [1, P(p, 'a2', 0.3), P(p, 'a3', 0.1), P(p, 'a4', 0.03)];
    const hard = P(p, 'hardness', 0.4) * (0.6 + 0.6 * n.vel);
    const decay = P(p, 'decay', 1.5);
    const va = velAmp(n.vel);
    this.nm = 0;
    for (let k = 0; k < 4; k++) {
      const f = n.freq * ratios[k];
      if (f > 17000) continue;
      const w = (2 * Math.PI * f) / SR;
      const tau = decay / 3 / (1 + 0.55 * (ratios[k] - 1));
      const r = Math.exp(-1 / (Math.max(0.01, tau) * SR));
      const j = this.nm++;
      this.b1[j] = 2 * r * Math.cos(w);
      this.b2[j] = -r * r;
      this.g[j] = amps[k] * (k === 0 ? 1 : 0.5 + hard) * Math.sin(w) * va;
      this.y1[j] *= 0.3; this.y2[j] *= 0.3; // re-strike damps what was ringing
    }
    // Mallet contact: half-sine pulse, shorter when harder.
    const L = Math.max(2, Math.round((0.35 + (1 - hard) * 2.2) * 0.001 * SR));
    if (this.exc.length !== L) this.exc = new Float64Array(L);
    let s = 0;
    for (let i = 0; i < L; i++) { this.exc[i] = Math.sin((Math.PI * (i + 0.5)) / L); s += this.exc[i]; }
    for (let i = 0; i < L; i++) this.exc[i] /= s;
    this.excPos = 0;
    this.noiseAmt = P(p, 'noise') * va;
    this.noiseEnv = 1;
    this.noiseC = Math.exp(-1 / (0.006 * SR));
    this.env.set(0.0005, 0.01, 1, P(p, 'aR', 0.15) + decay * 0.3);
    this.env.gateOn();
    this.peak = 1;
    this.ctr = 0;
  }
  protected noteOff(): void { this.env.gateOff(); }
  kill(): void { this.env.kill(); this.gated = false; }
  get level(): number { return this.env.value * this.peak; }
  protected process(out: Float32Array, from: number, to: number): void {
    const tremD = P(this.p, 'tremDepth'), tremR = P(this.p, 'tremRate');
    const nm = this.nm, y1 = this.y1, y2 = this.y2, b1 = this.b1, b2 = this.b2, g = this.g;
    let trem = 1;
    let pk = 0;
    for (let i = from; i < to; i++) {
      if (tremD > 0 && (this.ctr++ & (CTRL - 1)) === 0) {
        this.phTrem += (tremR * CTRL) / SR; this.phTrem -= Math.floor(this.phTrem);
      }
      if (tremD > 0) trem = 1 - tremD * 0.5 * (1 + sin1(this.phTrem));
      const x = this.excPos < this.exc.length ? this.exc[this.excPos++] : 0;
      let y = 0;
      for (let k = 0; k < nm; k++) {
        const v = b1[k] * y1[k] + b2[k] * y2[k] + g[k] * x;
        y2[k] = y1[k]; y1[k] = v;
        y += v;
      }
      if (this.noiseEnv > 1e-4) { y += this.hp.hp(this.noise.white()) * this.noiseAmt * this.noiseEnv; this.noiseEnv *= this.noiseC; }
      const e = this.env.next();
      const o = y * e * trem;
      out[i] = o;
      const ao = o < 0 ? -o : o;
      if (ao > pk) pk = ao;
    }
    this.peak = pk;
    if (this.env.idle || (this.excPos >= this.exc.length && pk < 1e-4)) {
      this.sounding = false;
      for (let k = 0; k < 4; k++) { y1[k] = 0; y2[k] = 0; }
      this.env.value = 0; this.env.stage = 0;
    }
  }
}

// ── Karplus–Strong plucked string ─────────────────────────────────────────
export class KarplusVoice extends Voice {
  private buf = new Float32Array(4096);
  private len = 100;
  private w = 0;
  private s = 0.3;
  private apC = 0; private apX1 = 0; private apY1 = 0;
  private prev = 0;
  private gain = 0.99;
  private env = new Adsr();
  private noise: FastNoise;
  private lp = new OnePole(3000);
  private body = new Svf();
  private bodyAmt = 0;
  private sub = 0; private subC = 1; private phSub = 0; private incSub = 0;
  private p: Patch;
  private peak = 0;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.noise = new FastNoise(rng.uint32());
    this.body.set(200 + rng.next() * 80, 1.2);
  }
  protected begin(n: NoteOn): void {
    const p = this.p;
    const f = clamp(n.freq, 25, 2400);
    const bright = clamp(P(p, 'brightness', 0.4) * (0.75 + 0.35 * n.vel), 0.05, 0.98);
    this.s = 0.5 * (1 - bright);
    const D = SR / f - this.s;
    const N = Math.max(2, Math.floor(D - 0.5));
    const d = D - N;
    this.apC = (1 - d) / (1 + d);
    this.len = N;
    if (this.buf.length < N + 2) this.buf = new Float32Array(N + 2);
    const decay = Math.max(0.1, P(p, 'decay', 2));
    this.gain = Math.pow(10, -3 / (decay * f));
    // Excitation: one period of low-passed noise with a pick-position comb, mixed into the string.
    const va = velAmp(n.vel);
    this.lp.set(P(p, 'excite', 2500) * (0.6 + 0.6 * n.vel));
    this.lp.reset();
    const pick = Math.max(1, Math.round(clamp(P(p, 'pickPos', 0.2), 0.05, 0.5) * N));
    const tmp = new Float32Array(N);
    let mean = 0;
    for (let i = 0; i < N; i++) { tmp[i] = this.lp.lp(this.noise.white()); mean += tmp[i]; }
    mean /= N;
    let mx = 0;
    for (let i = 0; i < N; i++) { tmp[i] -= mean; }
    const ex = new Float32Array(N);
    for (let i = 0; i < N; i++) { ex[i] = tmp[i] - (i >= pick ? tmp[i - pick] : 0); mx = Math.max(mx, Math.abs(ex[i])); }
    const sc = (0.9 * va) / Math.max(1e-6, mx);
    const legato = this.wasSounding;
    for (let i = 0; i < N; i++) {
      const idx = (this.w + i) % N;
      this.buf[idx] = (legato ? this.buf[idx] * 0.25 : 0) + ex[i] * sc;
    }
    if (!legato) { this.apX1 = 0; this.apY1 = 0; this.prev = 0; this.w = 0; }
    this.w = this.w % N;
    this.bodyAmt = P(p, 'body');
    this.sub = P(p, 'subMix') * va;
    this.subC = Math.exp(-1 / (decay * 0.5 * SR));
    this.incSub = f * INV_SR;
    this.env.set(0.0005, 0.01, 1, P(p, 'aR', 0.1));
    this.env.gateOn();
    this.peak = 1;
  }
  protected noteOff(): void { this.env.gateOff(); }
  kill(): void { this.env.kill(); this.gated = false; }
  get level(): number { return this.env.value * this.peak; }
  protected process(out: Float32Array, from: number, to: number): void {
    const N = this.len, buf = this.buf, s = this.s, c = this.apC, g = this.gain;
    let w = this.w, prev = this.prev, x1 = this.apX1, y1 = this.apY1;
    let pk = 0;
    for (let i = from; i < to; i++) {
      const v = buf[w];
      const f = (1 - s) * v + s * prev;
      prev = v;
      const ap = c * f + x1 - c * y1;
      x1 = f; y1 = ap;
      buf[w] = ap * g;
      w = w + 1 === N ? 0 : w + 1;
      let y = v;
      if (this.bodyAmt > 0) { this.body.process(v); y += this.body.bp * this.bodyAmt; }
      if (this.sub > 1e-5) { y += this.sub * sin1(this.phSub); this.sub *= this.subC; this.phSub += this.incSub; if (this.phSub >= 1) this.phSub -= 1; }
      const o = y * this.env.next();
      out[i] = o;
      const ao = o < 0 ? -o : o;
      if (ao > pk) pk = ao;
    }
    this.w = w; this.prev = prev; this.apX1 = Math.abs(x1) > 1e-20 ? x1 : 0; this.apY1 = Math.abs(y1) > 1e-20 ? y1 : 0;
    this.peak = pk;
    if (this.env.idle || pk < 1e-5) {
      this.sounding = false;
      this.buf.fill(0); this.apX1 = 0; this.apY1 = 0; this.prev = 0; this.body.reset();
      this.env.value = 0; this.env.stage = 0;
    }
  }
}

// ── Breath (flute / haze) ─────────────────────────────────────────────────
export class BreathVoice extends Voice {
  private ph = 0; private inc = 0;
  private amp = new Adsr();
  private pm: PitchMod;
  private noise: FastNoise;
  private bp = new Svf();
  private chiffHp = new OnePole(2200);
  private tone = new OnePole(4000);
  private chiff = 0; private chiffC = 0;
  private nGain = 0;
  private ctr = 0; private va = 1;
  private p: Patch;
  private h2: number; private h3: number; private wSine: number;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.pm = new PitchMod(rng, P(p, 'drift'), P(p, 'vibRate'), P(p, 'vibDepth'), P(p, 'vibDelay'));
    this.noise = new FastNoise(rng.uint32());
    this.tone.set(P(p, 'tone', 4000));
    this.h2 = P(p, 'h2'); this.h3 = P(p, 'h3');
    this.wSine = 1 / (1 + this.h2 + this.h3);
    this.ph = rng.next();
  }
  protected begin(n: NoteOn): void {
    const p = this.p;
    this.pm.note(n.freq, n.glideSec, n.legato);
    this.amp.set(P(p, 'aA', 0.05), P(p, 'aD', 0.3), P(p, 'aS', 0.85), P(p, 'aR', 0.2));
    this.amp.gateOn();
    this.va = velAmp(n.vel);
    this.chiff = P(p, 'chiff') * this.va * (n.legato ? 0.3 : 1);
    this.chiffC = Math.exp(-1 / (0.03 * SR));
    const Q = Math.max(0.7, P(p, 'noiseQ', 4));
    // Normalise band-passed noise so `noise` is roughly its RMS relative to the tone.
    const bw = n.freq / Q;
    this.nGain = P(p, 'noise') * Math.sqrt(SR / (2 * bw)) * 0.5 / Q;
    this.ctr = 0;
  }
  protected noteOff(): void { this.amp.gateOff(); }
  kill(): void { this.amp.kill(); this.gated = false; }
  get level(): number { return this.amp.value; }
  protected process(out: Float32Array, from: number, to: number): void {
    const Q = Math.max(0.7, P(this.p, 'noiseQ', 4));
    const h2 = this.h2, h3 = this.h3, ws = this.wSine;
    for (let i = from; i < to; i++) {
      if ((this.ctr++ & (CTRL - 1)) === 0) {
        const f = this.pm.step();
        this.inc = f * INV_SR;
        this.bp.set(Math.min(f, 15000), Q);
      }
      const a = this.amp.next();
      const p = this.ph;
      let y = sin1(p);
      if (h2 > 0 && this.inc < 0.24) y += h2 * sin1(2 * p);
      if (h3 > 0 && this.inc < 0.16) y += h3 * sin1(3 * p);
      y *= ws;
      const w = this.noise.white();
      this.bp.process(w);
      y += this.bp.bp * this.nGain;
      if (this.chiff > 1e-4) { y += this.chiffHp.hp(w) * this.chiff; this.chiff *= this.chiffC; }
      this.ph = p + this.inc; if (this.ph >= 1) this.ph -= 1;
      out[i] = this.tone.lp(y) * a * this.va;
    }
    if (this.amp.idle) { this.sounding = false; this.bp.reset(); }
  }
}

// ── Formant ───────────────────────────────────────────────────────────────
const VOWELS: number[][][] = [
  // flavour 0: low/male-ish   a, e, i, o, u
  [[730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010], [570, 840, 2410], [300, 870, 2240]],
  // flavour 1: high/female-ish
  [[850, 1220, 2810], [610, 2330, 2990], [310, 2790, 3310], [590, 920, 2710], [370, 950, 2670]],
  // flavour 2: soft, rounded choir
  [[650, 1080, 2650], [460, 1550, 2600], [300, 1900, 2700], [400, 750, 2400], [350, 600, 2400]],
];
const F_GAIN = [1, 0.55, 0.28];

export class FormantVoice extends Voice {
  private ph1 = 0; private ph2 = 0; private inc1 = 0; private inc2 = 0;
  private amp = new Adsr();
  private pm: PitchMod;
  private f = [new Svf(), new Svf(), new Svf()];
  private noise: FastNoise;
  private phMorph = 0; private phWob = 0;
  private ctr = 0; private va = 1;
  private p: Patch;
  private vA: number[]; private vB: number[];
  private detR: number;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    const fl = VOWELS[clamp(Math.round(P(p, 'flavor')), 0, 2)];
    this.vA = fl[clamp(Math.round(P(p, 'vowelA')), 0, 4)];
    this.vB = fl[clamp(Math.round(P(p, 'vowelB')), 0, 4)];
    this.pm = new PitchMod(rng, P(p, 'drift'), P(p, 'vibRate'), P(p, 'vibDepth'), 0.3);
    this.noise = new FastNoise(rng.uint32());
    this.phMorph = rng.next(); this.phWob = rng.next();
    this.ph1 = rng.next(); this.ph2 = rng.next();
    this.detR = cents(P(p, 'detune') / 2);
  }
  protected begin(n: NoteOn): void {
    const p = this.p;
    this.pm.note(n.freq, n.glideSec, n.legato);
    this.amp.set(P(p, 'aA', 0.2), P(p, 'aD', 0.5), P(p, 'aS', 0.9), P(p, 'aR', 1));
    this.amp.gateOn();
    this.va = velAmp(n.vel);
    this.ctr = 0;
  }
  protected noteOff(): void { this.amp.gateOff(); }
  kill(): void { this.amp.kill(); this.gated = false; }
  get level(): number { return this.amp.value; }
  private control(): void {
    const p = this.p;
    this.phWob += (0.7 * CTRL) / SR; this.phWob -= Math.floor(this.phWob);
    const f = this.pm.step() * cents(P(p, 'wobble') * sin1(this.phWob));
    this.inc1 = (f * this.detR) * INV_SR; this.inc2 = (f / this.detR) * INV_SR;
    this.phMorph += (P(p, 'morphRate', 0.1) * CTRL) / SR; this.phMorph -= Math.floor(this.phMorph);
    const m = 0.5 + 0.5 * sin1(this.phMorph);
    const q = P(p, 'q', 6);
    for (let k = 0; k < 3; k++) {
      const fk = this.vA[k] + (this.vB[k] - this.vA[k]) * m;
      this.f[k].set(Math.max(fk, f * 1.05), k === 0 ? q * 0.6 : q);
    }
  }
  protected process(out: Float32Array, from: number, to: number): void {
    const p = this.p;
    const wS = P(p, 'saw', 0.7), wP = P(p, 'pulse', 0.3), br = P(p, 'breath');
    const two = this.detR > 1.0001;
    const q = P(p, 'q', 6);
    for (let i = from; i < to; i++) {
      if ((this.ctr++ & (CTRL - 1)) === 0) this.control();
      const a = this.amp.next();
      const p1 = this.ph1, d1 = this.inc1;
      let src = wS * (2 * p1 - 1 - polyBlep(p1, d1));
      let q1 = p1 - 0.3; if (q1 < 0) q1 += 1;
      src += wP * ((p1 < 0.3 ? 1 : -1) + polyBlep(p1, d1) - polyBlep(q1, d1) + 0.4);
      if (two) { const p2 = this.ph2, d2 = this.inc2; src = 0.6 * src + 0.6 * wS * (2 * p2 - 1 - polyBlep(p2, d2)); this.ph2 = p2 + d2; if (this.ph2 >= 1) this.ph2 -= 1; }
      src += br * this.noise.white() * 2;
      this.ph1 = p1 + d1; if (this.ph1 >= 1) this.ph1 -= 1;
      let y = 0;
      for (let k = 0; k < 3; k++) { this.f[k].process(src); y += this.f[k].bp * F_GAIN[k] / (k === 0 ? q * 0.6 : q); }
      out[i] = y * a * this.va * 1.6;
    }
    if (this.amp.idle) { this.sounding = false; for (const f of this.f) f.reset(); }
  }
}

// ── Grain ─────────────────────────────────────────────────────────────────
export class GrainVoice extends Voice {
  private ph = 0; private inc = 0; private pos = 0; private len = 1; private va = 1;
  private p: Patch;
  private oct: number; private fifth: number; private shape: number;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.oct = P(p, 'octave'); this.fifth = P(p, 'fifth'); this.shape = P(p, 'shape');
  }
  protected begin(n: NoteOn): void {
    this.len = Math.max(32, Math.round(P(this.p, 'grainMs', 40) * (0.8 + 0.4 * this.rng.next()) * 0.001 * SR));
    this.pos = 0;
    this.inc = n.freq * INV_SR;
    this.ph = this.rng.next();
    this.va = velAmp(n.vel) / (1 + this.oct + this.fifth);
  }
  protected noteOff(): void { /* grains play to completion */ }
  kill(): void { this.pos = Math.max(this.pos, this.len - 64); }
  get level(): number { return this.va * (1 - this.pos / this.len); }
  protected process(out: Float32Array, from: number, to: number): void {
    const L = this.len, oct = this.oct, fifth = this.fifth, inc = this.inc;
    for (let i = from; i < to; i++) {
      if (this.pos >= L) { out[i] = 0; continue; }
      const t = this.pos / L;
      const w = this.shape > 0.5 ? (t < 0.08 ? t / 0.08 : Math.exp(-(t - 0.08) * 5) * (1 - t)) : 0.5 - 0.5 * sin1(t + 0.25) * 1;
      const p = this.ph;
      let y = sin1(p);
      if (oct > 0 && inc < 0.24) y += oct * sin1(2 * p);
      if (fifth > 0 && inc < 0.32) y += fifth * sin1(1.5 * p);
      this.ph = p + inc; if (this.ph >= 2) this.ph -= 2; // period-2 so the fifth stays continuous
      out[i] = y * w * this.va;
      this.pos++;
    }
    if (this.pos >= L) this.sounding = false;
  }
}

// ── Noise bed: tape hiss and crackle ──────────────────────────────────────
export class NoiseBedVoice extends Voice {
  private noise: FastNoise;
  private hp1 = new OnePole(500); private hp2 = new OnePole(500);
  private lp = new Svf();
  private crackBp = new Svf();
  private crack = 0;
  private amp = new Adsr();
  private motion: Drift;
  private ctr = 0;
  private p: Patch;
  private va = 1;
  constructor(rng: Rng, p: Patch) {
    super(rng);
    this.p = p;
    this.noise = new FastNoise(rng.uint32());
    this.hp1.set(P(p, 'hpf', 500)); this.hp2.set(P(p, 'hpf', 500));
    this.crackBp.set(2600 + rng.next() * 1800, 0.9);
    this.motion = new Drift(0.15, () => rng.bi());
  }
  protected begin(n: NoteOn): void {
    this.amp.set(1.5, 0.1, 1, 2);
    this.amp.gateOn();
    this.va = velAmp(n.vel);
    this.ctr = 0;
  }
  protected noteOff(): void { this.amp.gateOff(); }
  kill(): void { this.amp.kill(); this.gated = false; }
  get level(): number { return this.amp.value; }
  protected process(out: Float32Array, from: number, to: number): void {
    const p = this.p;
    const hiss = P(p, 'hiss', 0.4), rate = P(p, 'crackleRate', 3) / SR, cr = P(p, 'crackle', 0.3), mo = P(p, 'motion', 0.1);
    let m = 1;
    for (let i = from; i < to; i++) {
      if ((this.ctr++ & 63) === 0) {
        m = 1 + this.motion.step(64) * mo * 2;
        this.lp.set(P(p, 'lpf', 7000) * (1 + (m - 1) * 0.5), 0.6);
      }
      const w = this.noise.white();
      let y = this.lp.process(this.hp2.hp(this.hp1.hp(w))) * hiss * m;
      if (this.noise.uniform() < rate) { const u = this.noise.uniform(); this.crack += (this.noise.uniform() < 0.5 ? -1 : 1) * cr * (0.2 + 0.8 * u * u); }
      if (this.crack !== 0) {
        this.crackBp.process(this.crack);
        y += this.crackBp.bp * 1.4;
        this.crack *= 0.72;
        if (Math.abs(this.crack) < 1e-6) this.crack = 0;
      }
      out[i] = y * this.amp.next() * this.va;
    }
    if (this.amp.idle) this.sounding = false;
  }
}
