/**
 * Spatial effects: a modulated 8-line feedback delay network reverb and a
 * tempo-synced stereo delay with filtered, saturated, diffused feedback.
 *
 * FDN: orthogonal (Hadamard) feedback matrix, per-line attenuation chosen so
 * every line reaches −60 dB after the requested decay, and per-line low-pass
 * damping so highs decay faster. Gains < 1 with an orthogonal matrix make the
 * loop unconditionally stable. Input passes a high-pass (no low-end wash),
 * a pre-delay and four series allpass diffusers.
 */
import { SR, DelayLine, SoftSat, sin1, clamp } from './core.ts';
import { Allpass, Biquad } from './filters.ts';
import type { Rng } from '../engine/rng.ts';

const BASE_MS = [29.7, 37.1, 41.1, 43.7, 53.0, 59.9, 67.7, 73.3];

export interface ReverbParams { size: number; decay: number; damping: number; preDelayMs: number; width: number; mod: number }

export class FdnReverb {
  private bufs: Float32Array[];
  private masks: Int32Array;
  private wi = new Int32Array(8);
  private len: Float64Array;
  private g = new Float64Array(8);
  private dz = new Float64Array(8);
  private dampA: number;
  private s = new Float64Array(8);
  private y = new Float64Array(8);
  private modOff = new Float64Array(8);
  private preL: Float32Array; private preR: Float32Array; private preW = 0; private preLen: number;
  private hpL = new Biquad('highpass', 220, 0.6);
  private hpR = new Biquad('highpass', 220, 0.6);
  private apBuf: Float32Array[]; private apLen: Int32Array; private apPos = new Int32Array(8); private apG: Float64Array;
  private ph: number[] = [];
  private modDepth: number;
  private width: number;
  private ctr = 0;
  private decayBase: number;
  private decayMul = -1;
  constructor(p: ReverbParams, rng: Rng) {
    const scale = 0.55 + p.size * 0.9;
    this.len = Float64Array.from(BASE_MS.map((ms) => Math.round(ms * scale * 0.001 * SR + rng.int(0, 7))));
    this.modDepth = p.mod * 0.0006 * SR;
    this.bufs = [];
    this.masks = new Int32Array(8);
    for (let k = 0; k < 8; k++) {
      let n = 1;
      while (n < this.len[k] + this.modDepth + 8) n <<= 1;
      this.bufs.push(new Float32Array(n));
      this.masks[k] = n - 1;
    }
    this.decayBase = Math.max(0.2, p.decay);
    this.setDecay(1);
    const dampHz = 1800 + (1 - p.damping) * 7000;
    this.dampA = 1 - Math.exp((-2 * Math.PI * dampHz) / SR);
    this.preLen = Math.max(1, Math.round(p.preDelayMs * 0.001 * SR));
    this.preL = new Float32Array(this.preLen); this.preR = new Float32Array(this.preLen);
    const d = [4.77, 3.59, 12.73, 9.31].map((ms) => Math.round(ms * 0.001 * SR * (0.7 + p.size * 0.5)));
    const lens = [...d, ...d.map((n, i) => n + 7 + i * 3)];
    this.apBuf = lens.map((n) => new Float32Array(n));
    this.apLen = Int32Array.from(lens);
    this.apG = Float64Array.from([0.65, 0.65, 0.55, 0.55, 0.65, 0.65, 0.55, 0.55]);
    for (let i = 0; i < 8; i++) this.ph.push(rng.next());
    this.width = p.width;
  }
  /** Scale decay time (automation); recomputes line gains. */
  setDecay(mul: number): void {
    if (this.decayMul > 0 && Math.abs(mul - this.decayMul) < 0.01) return;
    this.decayMul = mul;
    const T = clamp(this.decayBase * mul, 0.2, 14);
    for (let k = 0; k < 8; k++) this.g[k] = Math.pow(10, (-3 * this.len[k]) / (T * SR));
  }
  private ap(k: number, x: number): number {
    const b = this.apBuf[k], p = this.apPos[k], g = this.apG[k];
    const d = b[p];
    const v = x + g * d;
    b[p] = v;
    this.apPos[k] = p + 1 === this.apLen[k] ? 0 : p + 1;
    return d - g * v;
  }
  /** Process stereo send (in) → stereo wet (out, overwritten). */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    const s = this.s, bufs = this.bufs, masks = this.masks, wi = this.wi, len = this.len, g = this.g, dz = this.dz, mo = this.modOff;
    const da = this.dampA;
    const md = this.modDepth;
    const w = this.width;
    const h = 0.35355339059327373;
    for (let i = 0; i < n; i++) {
      // pre-delay (circular, length preLen)
      const pl = this.preL[this.preW], pr = this.preR[this.preW];
      this.preL[this.preW] = this.hpL.process(inL[i]);
      this.preR[this.preW] = this.hpR.process(inR[i]);
      this.preW = this.preW + 1 === this.preLen ? 0 : this.preW + 1;
      let l = pl, r = pr;
      l = this.ap(0, l); l = this.ap(1, l); l = this.ap(2, l); l = this.ap(3, l);
      r = this.ap(4, r); r = this.ap(5, r); r = this.ap(6, r); r = this.ap(7, r);
      if ((this.ctr++ & 15) === 0 && md > 0) {
        for (let k = 0; k < 4; k++) {
          this.ph[k] += ((0.13 + k * 0.071) * 16) / SR; if (this.ph[k] >= 1) this.ph[k] -= 1;
          mo[k] = md * sin1(this.ph[k]);
        }
      }
      for (let k = 0; k < 8; k++) {
        const b = bufs[k], m = masks[k];
        // read len (+ modulation) samples behind the write index, linear interpolation
        const pos = wi[k] - len[k] - mo[k];
        const ip = Math.floor(pos);
        const f = pos - ip;
        const a0 = b[ip & m], a1 = b[(ip + 1) & m];
        const v = a0 + (a1 - a0) * f;
        dz[k] += da * (v - dz[k]);
        s[k] = dz[k] * g[k];
      }
      // Fast Walsh–Hadamard transform (orthonormal).
      const a0 = s[0] + s[1], a1 = s[0] - s[1], a2 = s[2] + s[3], a3 = s[2] - s[3];
      const a4 = s[4] + s[5], a5 = s[4] - s[5], a6 = s[6] + s[7], a7 = s[6] - s[7];
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
      const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
      const y = this.y;
      y[0] = (b0 + b4) * h + l; y[1] = (b1 + b5) * h + r; y[2] = (b2 + b6) * h + l; y[3] = (b3 + b7) * h + r;
      y[4] = (b0 - b4) * h - l; y[5] = (b1 - b5) * h - r; y[6] = (b2 - b6) * h + l * 0.5; y[7] = (b3 - b7) * h - r * 0.5;
      for (let k = 0; k < 8; k++) { bufs[k][wi[k]] = y[k]; wi[k] = (wi[k] + 1) & masks[k]; }
      const oL = s[0] - s[2] + s[4] + s[6] * 0.7 - s[3] * 0.5;
      const oR = s[1] - s[3] + s[5] - s[7] * 0.7 + s[2] * 0.5;
      const mm = (oL + oR) * 0.5, sd = (oL - oR) * 0.5 * w;
      outL[i] = (mm + sd) * 0.5;
      outR[i] = (mm - sd) * 0.5;
    }
    for (let k = 0; k < 8; k++) if (!(Math.abs(dz[k]) > 1e-25)) dz[k] = 0;
  }
}

export interface DelayParams { beats: number; beatsR: number; feedback: number; lowCut: number; highCut: number; diffusion: number; modDepth: number; drive: number }

export class StereoDelay {
  private dl: DelayLine; private dr: DelayLine;
  private tl: number; private tr: number;
  private hpL: Biquad; private hpR: Biquad; private lpL: Biquad; private lpR: Biquad;
  private satL: SoftSat; private satR: SoftSat;
  private apL: Allpass[]; private apR: Allpass[];
  private fb: number; private cross: boolean;
  private ph: number; private modDepth: number;
  private drive: number;
  private fbMul = 1;
  constructor(p: DelayParams, tempo: number, rng: Rng) {
    const beat = 60 / tempo;
    this.tl = p.beats * beat * SR;
    this.tr = p.beatsR * beat * SR;
    this.dl = new DelayLine(Math.ceil(this.tl + 0.02 * SR));
    this.dr = new DelayLine(Math.ceil(this.tr + 0.02 * SR));
    this.hpL = new Biquad('highpass', p.lowCut, 0.6); this.hpR = new Biquad('highpass', p.lowCut, 0.6);
    this.lpL = new Biquad('lowpass', p.highCut, 0.6); this.lpR = new Biquad('lowpass', p.highCut, 0.6);
    this.satL = new SoftSat(0.05); this.satR = new SoftSat(0.05);
    const dg = p.diffusion * 0.6;
    this.apL = [Math.round(0.0071 * SR), Math.round(0.0113 * SR)].map((n) => new Allpass(n, dg));
    this.apR = [Math.round(0.0083 * SR), Math.round(0.0127 * SR)].map((n) => new Allpass(n, dg));
    this.fb = Math.min(0.75, p.feedback);
    this.cross = Math.abs(p.beats - p.beatsR) < 1e-6;
    this.ph = rng.next();
    this.modDepth = p.modDepth * 0.001 * SR * 0.5;
    this.drive = 1 + p.drive * 2;
  }
  setFeedbackMul(m: number): void { this.fbMul = clamp(m, 0.3, 1.25); }
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    const fb = Math.min(0.85, this.fb * this.fbMul);
    for (let i = 0; i < n; i++) {
      this.ph += 0.21 / SR; if (this.ph >= 1) this.ph -= 1;
      const m = this.modDepth * sin1(this.ph);
      const yl = this.dl.readCubic(this.tl + m - 1);
      const yr = this.dr.readCubic(this.tr - m - 1);
      // Feedback path: band-limit, saturate (ADAA), diffuse.
      let fl = this.lpL.process(this.hpL.process(yl));
      let fr = this.lpR.process(this.hpR.process(yr));
      fl = this.satL.process(fl * this.drive) / this.drive;
      fr = this.satR.process(fr * this.drive) / this.drive;
      for (const a of this.apL) fl = a.process(fl);
      for (const a of this.apR) fr = a.process(fr);
      if (this.cross) {
        // Ping-pong: input enters left, echoes alternate sides.
        this.dl.write((inL[i] + inR[i]) * 0.7 + fr * fb);
        this.dr.write(fl * fb);
      } else {
        this.dl.write(inL[i] + fl * fb);
        this.dr.write(inR[i] + fr * fb);
      }
      outL[i] = yl; outR[i] = yr;
    }
  }
}
