/**
 * Channel strip for one instrument:
 * voices → drive (ADAA) → HPF / bright-tracking LPF / shelves / presence → chorus →
 * phaser → tape → autopan → gain (calibrated + automation) → width/pan → sends.
 */
import { SR, SoftSat, clamp } from '../dsp/core.ts';
import { Biquad, Svf } from '../dsp/filters.ts';
import { Chorus, Phaser, Tape, AutoPan, Widener } from '../dsp/effects.ts';
import { SynthInstrument } from '../synth/instrument.ts';
import type { InstrumentSpec } from '../engine/types.ts';
import type { Rng } from '../engine/rng.ts';
import { Lane, dbToLin } from './automation.ts';

export interface Globals {
  /** Per-block start/end values of the master automation lanes. */
  bright: number;
  width: number;
  delayMul: number;
  reverbMul: number;
  masterGain0: number;
  masterGain1: number;
}

export interface ChannelOptions { effects: boolean; gainDb?: number; barSec: number }

export class Channel {
  readonly spec: InstrumentSpec;
  readonly synth: SynthInstrument;
  readonly L: Float32Array;
  readonly R: Float32Array;
  cursor = 0;
  private satL: SoftSat | null = null; private satR: SoftSat | null = null; private driveG = 1;
  private hpL: Biquad; private hpR: Biquad; private hp2L: Biquad | null = null; private hp2R: Biquad | null = null;
  private lpL = new Svf(); private lpR = new Svf();
  private eqL: Biquad[] = []; private eqR: Biquad[] = [];
  private chorus: Chorus | null = null;
  private phaser: Phaser | null = null;
  private tape: Tape | null = null;
  private autopan: AutoPan | null = null;
  private widener: Widener | null = null;
  private gainLane: Lane | null;
  private baseGain: number;
  private lpBase: number;
  private lastLp = -1;
  private silentBlocks = 0;
  private sideGain: number;
  private panL: number; private panR: number;
  private effects: boolean;
  /** Gain at the end of the previous block (for click-free ramps). */
  private prevGain = -1;
  constructor(spec: InstrumentSpec, rng: Rng, blockSize: number, lane: Lane | null, opts: ChannelOptions) {
    this.spec = spec;
    this.synth = new SynthInstrument(spec, rng, blockSize);
    this.L = new Float32Array(blockSize);
    this.R = new Float32Array(blockSize);
    this.effects = opts.effects;
    const ins = spec.inserts;
    if (ins.drive > 0.01) { this.satL = new SoftSat(0.06); this.satR = new SoftSat(0.06); this.driveG = 1 + ins.drive * 3; }
    const hpf = Math.max(20, spec.eq.hpf);
    this.hpL = new Biquad('highpass', hpf, 0.707); this.hpR = new Biquad('highpass', hpf, 0.707);
    if (spec.role !== 'bass' && spec.algo !== 'drum') { this.hp2L = new Biquad('highpass', hpf, 0.54); this.hp2R = new Biquad('highpass', hpf, 0.54); }
    this.lpBase = Math.min(spec.eq.lpf, 20000 - spec.distance * 8000);
    const eq: [('lowshelf' | 'peak' | 'highshelf'), number, number, number][] = [];
    if (Math.abs(spec.eq.lowShelfDb) > 0.1) eq.push(['lowshelf', 160, 0.7, spec.eq.lowShelfDb]);
    if (Math.abs(spec.eq.presenceDb) > 0.1) eq.push(['peak', 2800, 0.8, spec.eq.presenceDb]);
    if (Math.abs(spec.eq.airDb) > 0.1) eq.push(['highshelf', 10000, 0.7, spec.eq.airDb]);
    for (const [t, f, q, g] of eq) { this.eqL.push(new Biquad(t, f, q, g)); this.eqR.push(new Biquad(t, f, q, g)); }
    if (opts.effects) {
      if (ins.chorus > 0.01) this.chorus = new Chorus(ins.chorus, rng);
      if (ins.phaser > 0.01) this.phaser = new Phaser(ins.phaser, rng);
      if (ins.tape > 0.01) this.tape = new Tape(ins.tape, rng);
      if (ins.autopan > 0.01) this.autopan = new AutoPan(ins.autopan, opts.barSec * (rng.chance(0.5) ? 2 : 4), rng);
    }
    if (spec.role !== 'bass' && spec.algo !== 'drum' && spec.width > 0.4) this.widener = new Widener((spec.width - 0.3) * 0.75, rng);
    this.gainLane = lane;
    this.baseGain = opts.gainDb ?? spec.gainDb;
    this.sideGain = spec.role === 'bass' ? 0.15 : clamp(0.45 + spec.width * 0.7, 0, 1.3);
    const a = (clamp(spec.pan, -1, 1) + 1) * 0.25 * Math.PI;
    this.panL = Math.cos(a) * Math.SQRT2; this.panR = Math.sin(a) * Math.SQRT2;
  }

  /** Render the instrument's voices up to offset `to` in the current block. */
  advance(to: number): void {
    if (to > this.cursor) { this.synth.render(this.L, this.R, this.cursor, to); this.cursor = to; }
  }

  /**
   * Finish the block: process the strip and accumulate into dry bus and sends.
   * Returns false when the channel is silent and was skipped.
   */
  finish(n: number, blockStart: number, g: Globals, outL: Float32Array, outR: Float32Array,
    sends: { dL: Float32Array; dR: Float32Array; nL: Float32Array; nR: Float32Array; fL: Float32Array; fR: Float32Array } | null): boolean {
    this.advance(n);
    this.cursor = 0;
    const L = this.L, R = this.R;
    let energy = 0;
    for (let i = 0; i < n; i++) energy += Math.abs(L[i]) + Math.abs(R[i]);
    if (!(energy > 1e-7)) {
      if (!Number.isFinite(energy)) { L.fill(0); R.fill(0); }
      // Keep processing briefly after the voices stop so effect tails ring out.
      if (++this.silentBlocks > (SR * 0.6) / n) { L.fill(0, 0, n); R.fill(0, 0, n); return false; }
    } else this.silentBlocks = 0;

    if (this.satL && this.satR) {
      const dg = this.driveG;
      for (let i = 0; i < n; i++) { L[i] = this.satL.process(L[i] * dg) / dg; R[i] = this.satR.process(R[i] * dg) / dg; }
    }
    this.hpL.processBlock(L, n); this.hpR.processBlock(R, n);
    if (this.hp2L && this.hp2R) { this.hp2L.processBlock(L, n); this.hp2R.processBlock(R, n); }
    const lp = clamp(this.lpBase * clamp(Math.pow(g.bright, 1.6), 0.25, 1.8), 200, 21000);
    if (Math.abs(lp - this.lastLp) > 1) { this.lpL.set(lp, 0.62); this.lpR.set(lp, 0.62); this.lastLp = lp; }
    for (let i = 0; i < n; i++) { L[i] = this.lpL.process(L[i]); R[i] = this.lpR.process(R[i]); }
    for (let k = 0; k < this.eqL.length; k++) { this.eqL[k].processBlock(L, n); this.eqR[k].processBlock(R, n); }
    if (this.effects) {
      this.chorus?.process(L, R, n);
      this.phaser?.process(L, R, n);
      this.tape?.process(L, R, n);
      this.autopan?.process(L, R, n);
    }
    this.widener?.process(L, R, n, g.width);
    // Gain: calibrated + per-instrument automation (dB) + master automation, ramped per sample.
    const autoDb0 = this.gainLane ? this.gainLane.at(blockStart) : 0;
    const autoDb1 = this.gainLane ? this.gainLane.at(blockStart + n) : 0;
    const g0 = this.prevGain >= 0 ? this.prevGain : dbToLin(this.baseGain + autoDb0) * g.masterGain0;
    const g1 = dbToLin(this.baseGain + autoDb1) * g.masterGain1;
    this.prevGain = g1;
    const side = this.sideGain * g.width;
    const pl = this.panL, pr = this.panR;
    const inc = (g1 - g0) / n;
    let gg = g0;
    for (let i = 0; i < n; i++) {
      gg += inc;
      const m = (L[i] + R[i]) * 0.5, s = (L[i] - R[i]) * 0.5 * side;
      const l = (m + s) * gg * pl, r = (m - s) * gg * pr;
      L[i] = l; R[i] = r;
      outL[i] += l; outR[i] += r;
    }
    if (sends) {
      const sp = this.spec.sends;
      const d = sp.delay * g.delayMul, nr = sp.near * g.reverbMul, fr = sp.far * g.reverbMul;
      for (let i = 0; i < n; i++) {
        const l = L[i], r = R[i];
        if (d > 0) { sends.dL[i] += l * d; sends.dR[i] += r * d; }
        if (nr > 0) { sends.nL[i] += l * nr; sends.nR[i] += r * nr; }
        if (fr > 0) { sends.fL[i] += l * fr; sends.fR[i] += r * fr; }
      }
    }
    L.fill(0, 0, n); R.fill(0, 0, n);
    return true;
  }
}
