/**
 * Modulation and character effects (block processed, stereo in place).
 * Chorus, phaser, tape (wow/flutter + saturation + HF loss), autopan.
 */
import { SR, sin1, SoftSat, DelayLine, Drift } from './core.ts';
import { OnePole } from './filters.ts';
import type { Rng } from '../engine/rng.ts';

/** Stereo chorus: one modulated tap per side, LFOs in quadrature. */
export class Chorus {
  private dl = new DelayLine(Math.ceil(0.04 * SR));
  private dr = new DelayLine(Math.ceil(0.04 * SR));
  private ph: number;
  private rate: number;
  private base = 0.013 * SR;
  private depth: number;
  private mix: number;
  constructor(amount: number, rng: Rng) {
    this.ph = rng.next();
    this.rate = 0.25 + rng.next() * 0.5;
    this.depth = (0.0015 + amount * 0.003) * SR;
    this.mix = Math.min(0.5, amount * 0.8);
  }
  process(L: Float32Array, R: Float32Array, n: number): void {
    const inc = this.rate / SR;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      this.dl.write(l); this.dr.write(r);
      const ml = this.base + this.depth * sin1(this.ph);
      const mr = this.base + this.depth * sin1(this.ph + 0.25);
      this.ph += inc; if (this.ph >= 1) this.ph -= 1;
      const wl = this.dl.readCubic(ml), wr = this.dr.readCubic(mr);
      L[i] = l * (1 - this.mix * 0.5) + wl * this.mix;
      R[i] = r * (1 - this.mix * 0.5) + wr * this.mix;
    }
  }
}

/** Four-stage stereo phaser with gentle feedback and exponential sweep. */
export class Phaser {
  private zl = new Float64Array(4); private zr = new Float64Array(4);
  private fbl = 0; private fbr = 0;
  private ph: number; private rate: number; private mix: number;
  private al = 0; private ar = 0; private ctr = 0;
  constructor(amount: number, rng: Rng) {
    this.ph = rng.next();
    this.rate = 0.05 + rng.next() * 0.2;
    this.mix = Math.min(0.5, 0.2 + amount * 0.5);
  }
  private coef(f: number): number { const t = Math.tan((Math.PI * f) / SR); return (t - 1) / (t + 1); }
  process(L: Float32Array, R: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      if ((this.ctr++ & 31) === 0) {
        this.ph += (this.rate * 32) / SR; if (this.ph >= 1) this.ph -= 1;
        this.al = this.coef(250 * Math.pow(7, 0.5 + 0.5 * sin1(this.ph)));
        this.ar = this.coef(250 * Math.pow(7, 0.5 + 0.5 * sin1(this.ph + 0.18)));
      }
      let xl = L[i] + this.fbl * 0.3, xr = R[i] + this.fbr * 0.3;
      for (let k = 0; k < 4; k++) {
        const yl = this.al * xl + this.zl[k]; this.zl[k] = xl - this.al * yl; xl = yl;
        const yr = this.ar * xr + this.zr[k]; this.zr[k] = xr - this.ar * yr; xr = yr;
      }
      this.fbl = xl; this.fbr = xr;
      L[i] = L[i] * (1 - this.mix) + xl * this.mix;
      R[i] = R[i] * (1 - this.mix) + xr * this.mix;
    }
    for (let k = 0; k < 4; k++) { if (Math.abs(this.zl[k]) < 1e-20) this.zl[k] = 0; if (Math.abs(this.zr[k]) < 1e-20) this.zr[k] = 0; }
  }
}

/**
 * Tape character: correlated wow (slow random walk) and flutter (~6 Hz) as a
 * modulated delay, soft saturation with slight asymmetry, and HF loss.
 */
export class Tape {
  private dl = new DelayLine(Math.ceil(0.03 * SR));
  private dr = new DelayLine(Math.ceil(0.03 * SR));
  private wow: Drift;
  private flPh: number;
  private flRate: number;
  private wowDepth: number;
  private flDepth: number;
  private satL: SoftSat; private satR: SoftSat;
  private lpL: OnePole; private lpR: OnePole;
  private drive: number;
  private base = 0.008 * SR;
  constructor(amount: number, rng: Rng) {
    this.wow = new Drift(0.6 + rng.next() * 0.5, () => rng.bi());
    this.flPh = rng.next();
    this.flRate = 5 + rng.next() * 3;
    // Peak pitch deviation (cents) → delay modulation depth (samples): Δd = c·ln2/1200 / (2πf) · SR.
    const wowCents = 2 + amount * 7, flCents = 0.6 + amount * 2;
    this.wowDepth = Math.min(0.006 * SR, ((wowCents * Math.LN2) / 1200 / (2 * Math.PI * 0.7)) * SR);
    this.flDepth = ((flCents * Math.LN2) / 1200 / (2 * Math.PI * this.flRate)) * SR;
    this.satL = new SoftSat(0.1); this.satR = new SoftSat(0.1);
    this.lpL = new OnePole(17000 - amount * 7000); this.lpR = new OnePole(17000 - amount * 7000);
    this.drive = 1 + amount * 1.2;
  }
  process(L: Float32Array, R: Float32Array, n: number): void {
    let w = this.wow.step(0);
    const satL = this.satL, satR = this.satR, lpL = this.lpL, lpR = this.lpR, dl = this.dl, dr = this.dr;
    const drive = this.drive, inv = 1 / drive, flInc = this.flRate / SR;
    let d = this.base;
    for (let i = 0; i < n; i++) {
      if ((i & 15) === 0) {
        w = this.wow.step(16);
        d = this.base + w * this.wowDepth + sin1(this.flPh) * this.flDepth;
        this.flPh += flInc * 16; if (this.flPh >= 1) this.flPh -= 1;
      }
      dl.write(L[i]); dr.write(R[i]);
      const l = dl.read(d), r = dr.read(d);
      L[i] = lpL.lp(satL.process(l * drive) * inv);
      R[i] = lpR.lp(satR.process(r * drive) * inv);
    }
  }
  /** Latency in samples (constant base delay), for alignment reporting. */
  get latency(): number { return this.base; }
}

/** Tempo-related autopan (equal-power), period in seconds. */
export class AutoPan {
  private ph: number; private inc: number; private depth: number;
  constructor(amount: number, periodSec: number, rng: Rng) {
    this.ph = rng.next();
    this.inc = 1 / (periodSec * SR);
    this.depth = Math.min(0.85, amount);
  }
  process(L: Float32Array, R: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const p = this.depth * sin1(this.ph);
      this.ph += this.inc; if (this.ph >= 1) this.ph -= 1;
      const a = (p + 1) * 0.25 * Math.PI;
      L[i] *= Math.cos(a) * Math.SQRT2;
      R[i] *= Math.sin(a) * Math.SQRT2;
    }
  }
}

/**
 * Mono-compatible stereo widener. A side signal is synthesised from the
 * high-passed mid through a chain of allpass diffusers and added as
 * L = M + S', R = M − S'. The synthetic side cancels exactly in the mono sum
 * (L + R = 2M), so width never costs mono compatibility, and lows stay central.
 */
export class Widener {
  private bufs: Float32Array[];
  private pos: Int32Array;
  private g = 0.62;
  private hpZ = 0;
  private hpA: number;
  amount: number;
  constructor(amount: number, rng: Rng) {
    const ms = [3.1, 7.7, 11.3].map((m) => m * (0.85 + rng.next() * 0.3));
    this.bufs = ms.map((m) => new Float32Array(Math.round((m / 1000) * SR)));
    this.pos = new Int32Array(this.bufs.length);
    this.hpA = 1 - Math.exp((-2 * Math.PI * 280) / SR);
    this.amount = amount;
  }
  process(L: Float32Array, R: Float32Array, n: number, mul: number): void {
    const amt = this.amount * mul;
    if (amt <= 0.001) return;
    const g = this.g;
    for (let i = 0; i < n; i++) {
      const m = (L[i] + R[i]) * 0.5;
      this.hpZ += this.hpA * (m - this.hpZ);
      let x = m - this.hpZ;
      for (let k = 0; k < 3; k++) {
        const b = this.bufs[k], p = this.pos[k];
        const d = b[p];
        const v = x + g * d;
        b[p] = v;
        this.pos[k] = p + 1 === b.length ? 0 : p + 1;
        x = d - g * v;
      }
      const sd = x * amt;
      L[i] += sd; R[i] -= sd;
    }
  }
}
