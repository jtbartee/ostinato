/**
 * Synthesised percussion pieces. Each hit gets small seeded variations in
 * pitch, decay and tone so repeated hits are never sample-identical.
 *
 * Components per hit (enabled as the piece type requires):
 *   tonal body  — sine with exponential pitch sweep (kick, tom, snare, rim, click)
 *   modes       — up to four tuned resonators (wood, object)
 *   noise       — filtered white noise with attack/decay (snare, hat, shaker, brush, tick, rim)
 *   transient   — a brief high-passed noise click
 */
import { SR, sin1, SoftSat, clamp } from '../dsp/core.ts';
import { Svf, OnePole } from '../dsp/filters.ts';
import { Voice, type NoteOn } from './voice.ts';
import { FastNoise } from './noise.ts';
import { velAmp } from './tonal.ts';
import type { Rng } from '../engine/rng.ts';
import type { DrumPiece } from '../engine/types.ts';

const T = (sec: number) => Math.exp(-4.6 / (Math.max(0.0005, sec) * SR)); // −40 dB after `sec`

export class DrumVoice extends Voice {
  private kit: DrumPiece[];
  private noise: FastNoise;
  // tonal
  private ph = 0; private fEnd = 0; private fSweep = 0; private sweepC = 1; private tAmp = 0; private tC = 1;
  private ph2 = 0; private f2 = 0; private t2Amp = 0; private t2C = 1;
  // modes
  private nm = 0;
  private my1 = new Float64Array(4); private my2 = new Float64Array(4);
  private mb1 = new Float64Array(4); private mb2 = new Float64Array(4); private mg = new Float64Array(4);
  private excLeft = 0; private excLen = 1;
  // noise
  private nf = new Svf(); private nMode: 'bp' | 'hp' = 'bp'; private nAmp = 0; private nC = 1; private nAtt = 0; private nAttInc = 1;
  private nNorm = 1;
  // transient
  private clk = 0; private clkC = 1; private clkHp = new OnePole(3000);
  // output
  private lp = new OnePole(20000); private useLp = false;
  private sat = new SoftSat(0.15); private drive = 0;
  private peak = 1; private age = 0; private maxAge = 1;
  private fade = 1; private fadeC = 1;
  constructor(rng: Rng, kit: DrumPiece[]) {
    super(rng);
    this.kit = kit;
    this.noise = new FastNoise(rng.uint32());
  }
  protected begin(n: NoteOn): void {
    const piece = this.kit[clamp(n.key, 0, this.kit.length - 1)];
    const q = piece.params;
    const r = this.rng;
    const va = velAmp(n.vel) * piece.gain;
    const vr = (amt: number) => 1 + (r.next() * 2 - 1) * amt; // per-hit variation
    this.ph = 0; this.ph2 = 0; this.tAmp = 0; this.t2Amp = 0; this.nAmp = 0; this.clk = 0; this.nm = 0;
    this.nAtt = 1; this.nAttInc = 1; this.drive = 0; this.useLp = false;
    this.fade = 1; this.fadeC = 1;
    this.nf.reset();
    const P = (k: string, d: number) => (Number.isFinite(q[k]) ? q[k] : d);
    let len = 0.3;
    const setNoise = (mode: 'bp' | 'hp', f: number, Q: number, amp: number, decay: number, attack = 0) => {
      this.nMode = mode;
      this.nf.set(f * vr(0.04) * (0.85 + 0.3 * n.vel), Q);
      this.nNorm = mode === 'bp' ? Math.sqrt(SR / (2 * (f / Q))) * 0.35 / Q : 1;
      this.nAmp = amp * va;
      this.nC = T(decay * vr(0.08));
      if (attack > 0.0005) { this.nAtt = 0; this.nAttInc = 1 / (attack * SR); }
      len = Math.max(len, decay + attack);
    };
    switch (piece.type) {
      case 'kick': {
        const f0 = P('f0', 52) * vr(0.01);
        this.fEnd = f0; this.fSweep = P('sweep', 50) * vr(0.05); this.sweepC = Math.exp(-1 / (P('pitchDecay', 0.04) * SR));
        this.tAmp = va; this.tC = T(P('decay', 0.3) * vr(0.06));
        this.clk = P('click', 0.03) * va * 6; this.clkC = Math.exp(-1 / (0.0015 * SR));
        this.drive = P('tone', 0.1);
        const lp = P('lp', 0); if (lp > 0) { this.lp.set(lp); this.useLp = true; }
        len = P('decay', 0.3);
        break;
      }
      case 'snare': {
        const f0 = P('f0', 190) * vr(0.015);
        this.fEnd = f0; this.fSweep = f0 * 0.35; this.sweepC = Math.exp(-1 / (0.012 * SR));
        const tone = P('tone', 0.35);
        this.tAmp = va * tone; this.tC = T(P('decay', 0.15) * 0.55);
        this.f2 = f0 * 1.58; this.t2Amp = va * tone * 0.45; this.t2C = T(P('decay', 0.15) * 0.4);
        setNoise('bp', P('bp', 2000), 0.8, P('noise', 0.6), P('decay', 0.15));
        this.clk = va * 0.25; this.clkC = Math.exp(-1 / (0.001 * SR));
        const lp = P('lp', 0); if (lp > 0) { this.lp.set(lp); this.useLp = true; }
        break;
      }
      case 'rim': {
        const f0 = P('f0', 1100) * vr(0.02);
        this.fEnd = f0; this.fSweep = 0; this.tAmp = va * 0.8; this.tC = T(P('decay', 0.04));
        this.f2 = f0 * 2.3; this.t2Amp = va * 0.3; this.t2C = T(P('decay', 0.04) * 0.6);
        setNoise('bp', f0 * 2, 1.5, P('noise', 0.2), P('decay', 0.04) * 0.7);
        break;
      }
      case 'hat': {
        setNoise('hp', P('bp', 7000) * 0.75, 0.7, 0.55, P('decay', 0.05));
        this.lp.set(P('lp', 10000)); this.useLp = true;
        this.clk = va * 0.15; this.clkC = Math.exp(-1 / (0.0007 * SR));
        break;
      }
      case 'shaker': case 'brush': {
        setNoise('bp', P('bp', 4500), P('q', 1), piece.type === 'brush' ? 0.8 : 0.7, P('decay', 0.06), P('attack', 0.006) * vr(0.2));
        this.lp.set(P('lp', 8000)); this.useLp = true;
        break;
      }
      case 'click': {
        const f0 = P('f0', 2500) * vr(0.03);
        this.fEnd = f0; this.fSweep = 0; this.tAmp = va * 0.8; this.tC = T(P('decay', 0.005) * vr(0.15));
        len = P('decay', 0.005) + 0.01;
        break;
      }
      case 'tick': {
        setNoise('hp', P('hp', 4000), 0.7, 0.9, P('decay', 0.008));
        break;
      }
      case 'tom': {
        const f0 = P('f0', 140) * vr(0.015);
        this.fEnd = f0; this.fSweep = f0 * P('drop', 0.1) * 2; this.sweepC = Math.exp(-1 / (0.06 * SR));
        this.tAmp = va; this.tC = T(P('decay', 0.25) * vr(0.06));
        this.clk = P('hardness', 0.3) * va * 0.6; this.clkC = Math.exp(-1 / (0.002 * SR));
        len = P('decay', 0.25);
        break;
      }
      case 'wood': case 'object': {
        const f0 = P('f0', 600) * vr(0.015);
        const ratios = [1, P('r2', 2.4), P('r3', 4), P('r4', 0)];
        const hard = P('hardness', 0.4);
        const amps = [1, 0.5 * (0.5 + hard), 0.3 * (0.4 + hard), 0.18 * (0.3 + hard)];
        const decay = P('decay', 0.1) * vr(0.08);
        for (let k = 0; k < 4; k++) {
          const f = f0 * ratios[k];
          if (!(ratios[k] > 0) || f > 17000) continue;
          const w = (2 * Math.PI * f) / SR;
          const rr = Math.exp(-1 / ((decay / Math.sqrt(ratios[k])) * SR / 4.6));
          const j = this.nm++;
          this.mb1[j] = 2 * rr * Math.cos(w); this.mb2[j] = -rr * rr; this.mg[j] = amps[k] * Math.sin(w) * va;
          this.my1[j] = 0; this.my2[j] = 0;
        }
        this.excLen = Math.max(2, Math.round((0.2 + (1 - hard) * 1.2) * 0.001 * SR));
        this.excLeft = this.excLen;
        this.clk = hard * va * 0.3; this.clkC = Math.exp(-1 / (0.0008 * SR));
        len = decay;
        break;
      }
    }
    this.maxAge = Math.round((len + 0.05) * SR * 1.2);
    this.age = 0;
    this.peak = 1;
  }
  protected noteOff(): void { /* one-shot */ }
  kill(): void { this.fadeC = Math.exp(-1 / (0.004 * SR)); }
  get level(): number { return this.peak * this.fade; }
  protected process(out: Float32Array, from: number, to: number): void {
    let pk = 0;
    for (let i = from; i < to; i++) {
      let y = 0;
      if (this.tAmp > 1e-5) {
        const f = this.fEnd + this.fSweep;
        this.fSweep *= this.sweepC;
        let s = sin1(this.ph);
        this.ph += f / SR; if (this.ph >= 1) this.ph -= 1;
        if (this.drive > 0) s = this.sat.process(s * (1 + this.drive * 3)) / (1 + this.drive * 1.2);
        y += s * this.tAmp;
        this.tAmp *= this.tC;
      }
      if (this.t2Amp > 1e-5) {
        y += sin1(this.ph2) * this.t2Amp;
        this.ph2 += this.f2 / SR; if (this.ph2 >= 1) this.ph2 -= 1;
        this.t2Amp *= this.t2C;
      }
      if (this.nm > 0) {
        let x = 0;
        if (this.excLeft > 0) { x = Math.sin((Math.PI * (this.excLen - this.excLeft + 0.5)) / this.excLen) * (2 / this.excLen); this.excLeft--; }
        for (let k = 0; k < this.nm; k++) {
          const v = this.mb1[k] * this.my1[k] + this.mb2[k] * this.my2[k] + this.mg[k] * x;
          this.my2[k] = this.my1[k]; this.my1[k] = v; y += v;
        }
      }
      if (this.nAmp > 1e-5) {
        const w = this.noise.white();
        this.nf.process(w);
        let nz = this.nMode === 'bp' ? this.nf.bp * this.nNorm : this.nf.hp;
        if (this.nAtt < 1) { this.nAtt = Math.min(1, this.nAtt + this.nAttInc); nz *= this.nAtt * this.nAtt; }
        else this.nAmp *= this.nC;
        y += nz * this.nAmp;
      }
      if (this.clk > 1e-5) { y += this.clkHp.hp(this.noise.white()) * this.clk; this.clk *= this.clkC; }
      if (this.useLp) y = this.lp.lp(y);
      if (this.fadeC < 1) { this.fade *= this.fadeC; y *= this.fade; }
      out[i] = y;
      const a = y < 0 ? -y : y;
      if (a > pk) pk = a;
      this.age++;
    }
    this.peak = pk;
    if (this.age > this.maxAge && this.fadeC === 1) this.kill();
    if (this.fade < 1e-4 || (this.age > 256 && pk < 1e-5 && this.excLeft === 0)) {
      this.sounding = false;
      this.lp.reset(); this.nf.reset(); this.sat.reset();
    }
  }
}
