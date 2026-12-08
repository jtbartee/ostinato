/**
 * Offline block renderer.
 *
 * Composition (ticks) → sample-accurate events → channel strips → group buses
 * (stems) + shared delay / near reverb / far reverb returns → premaster.
 *
 * The premaster is exactly the sum of the stems (group buses and the effects
 * returns stem); everything after the channel strips is linear. DSP state
 * persists across blocks, so the result does not depend on how callers chunk
 * their `render()` calls.
 */
import { SR } from '../dsp/core.ts';
import { FdnReverb, StereoDelay } from '../dsp/reverb.ts';
import { SeedStreams } from '../engine/rng.ts';
import { LEAD_IN_SEC } from '../engine/compose.ts';
import { PPQ } from '../engine/version.ts';
import type { Composition, StemGroup } from '../engine/types.ts';
import { Channel, type Globals } from './channel.ts';
import { Lane, dbToLin } from './automation.ts';

export const BLOCK = 128;
export type StemName = StemGroup | 'effects';
export const STEM_ORDER: StemName[] = ['bass', 'percussion', 'motif', 'melodic', 'harmony', 'texture', 'effects'];

export interface RenderOptions {
  /** Collect per-group stems. */
  stems?: boolean;
  /** Override instrument gains (dB) by index, e.g. during calibration. */
  gainOverride?: number[];
  /** Render only these instruments (others muted). */
  only?: number[];
  /** Disable send effects (calibration). */
  dry?: boolean;
  /** Render this many samples instead of the full length. */
  lengthSamples?: number;
  /** Start rendering events from this sample (calibration excerpts). */
  startSample?: number;
}

interface EvTable { at: Int32Array; inst: Uint8Array; pitch: Int16Array; vel: Float32Array; gate: Int32Array; glide: Float32Array }

export class Renderer {
  readonly comp: Composition;
  readonly totalSamples: number;
  position = 0;
  private ev: EvTable;
  private evIdx = 0;
  private channels: (Channel | null)[];
  private groupOf: StemName[];
  private delay: StereoDelay | null;
  private near: FdnReverb | null;
  private far: FdnReverb | null;
  private lanes: { bright: Lane | null; reverb: Lane | null; delay: Lane | null; width: Lane | null; master: Lane | null };
  private trim: number;
  private bus = new Map<StemName, [Float32Array, Float32Array]>();
  private busL: Float32Array[] = [];
  private busR: Float32Array[] = [];
  private gainBuf = new Float32Array(BLOCK);
  private blkL = new Float32Array(BLOCK);
  private blkR = new Float32Array(BLOCK);
  private stemL = STEM_ORDER.map(() => new Float32Array(BLOCK));
  private stemR = STEM_ORDER.map(() => new Float32Array(BLOCK));
  private blockStart = 0;
  private blkRead = BLOCK;
  private sendBufs = {
    dL: new Float32Array(BLOCK), dR: new Float32Array(BLOCK), nL: new Float32Array(BLOCK), nR: new Float32Array(BLOCK),
    fL: new Float32Array(BLOCK), fR: new Float32Array(BLOCK),
  };
  private wet = { L: new Float32Array(BLOCK), R: new Float32Array(BLOCK) };
  private fadeStart: number;
  private fadeLen: number;
  private offset: number;
  readonly returns: { delay: number; near: number; far: number };
  /** Count of non-finite samples replaced with silence (should stay 0). */
  invalidSamples = 0;

  constructor(comp: Composition, opts: RenderOptions = {}) {
    this.comp = comp;
    this.offset = opts.startSample ?? 0;
    this.totalSamples = opts.lengthSamples ?? comp.timing.totalSamples;
    const streams = new SeedStreams(comp.seed);
    const ticksPerSec = (comp.tempo / 60) * PPQ;
    const toSample = (tick: number) => Math.round((LEAD_IN_SEC + tick / ticksPerSec) * SR) - this.offset;

    // Events → sample-accurate table.
    const only = opts.only ? new Set(opts.only) : null;
    const evs = comp.events
      .filter((e) => !only || only.has(e.inst))
      .map((e) => ({ e, s: Math.round((LEAD_IN_SEC + e.tick / ticksPerSec + e.offsetMs / 1000) * SR) - this.offset }))
      .filter(({ s }) => s >= 0 && s < this.totalSamples)
      .sort((a, b) => a.s - b.s || a.e.inst - b.e.inst || a.e.pitch - b.e.pitch);
    this.ev = {
      at: Int32Array.from(evs.map((x) => x.s)),
      inst: Uint8Array.from(evs.map((x) => x.e.inst)),
      pitch: Int16Array.from(evs.map((x) => x.e.pitch)),
      vel: Float32Array.from(evs.map((x) => x.e.vel)),
      gate: Int32Array.from(evs.map((x) => Math.max(1, Math.round((x.e.dur / ticksPerSec) * SR)))),
      glide: Float32Array.from(evs.map((x) => x.e.glide ?? 0)),
    };

    const laneFor = (inst: number, param: string) => {
      const l = comp.automation.find((a) => a.inst === inst && a.param === param);
      return l && l.points.length ? new Lane(l.points, toSample) : null;
    };
    this.channels = comp.instruments.map((spec) => {
      if (only && !only.has(spec.index)) return null;
      const gain = opts.gainOverride?.[spec.index];
      return new Channel(spec, streams.get('synthesis', `voice:${spec.id}`), BLOCK, laneFor(spec.index, 'gain'),
        { effects: true, gainDb: gain, barSec: comp.barSec });
    });
    this.groupOf = comp.instruments.map((s) => s.group);
    for (const g of STEM_ORDER) {
      const pair: [Float32Array, Float32Array] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
      this.bus.set(g, pair); this.busL.push(pair[0]); this.busR.push(pair[1]);
    }
    const fx = comp.effects;
    const dry = !!opts.dry;
    this.delay = dry ? null : new StereoDelay(fx.delay, comp.tempo, streams.get('effects', 'delay'));
    this.near = dry ? null : new FdnReverb(fx.near, streams.get('effects', 'near'));
    this.far = dry ? null : new FdnReverb(fx.far, streams.get('effects', 'far'));
    this.returns = fx.returns;
    this.lanes = {
      bright: laneFor(-1, 'bright'), reverb: laneFor(-1, 'reverb'), delay: laneFor(-1, 'delay'), width: laneFor(-1, 'width'),
      master: laneFor(-1, 'gain'),
    };
    this.trim = dbToLin(opts.gainOverride ? 0 : comp.mixTrimDb);
    const fadeSec = comp.timing.finalFadeSec;
    this.fadeLen = Math.max(1, Math.round(fadeSec * SR));
    this.fadeStart = opts.lengthSamples !== undefined ? Infinity : this.totalSamples - this.fadeLen;
  }

  get done(): boolean { return this.position >= this.totalSamples; }

  /**
   * Render up to `n` samples into outL/outR (premaster). If stems are enabled,
   * `stems` receives each stem's samples at the same offsets.
   * Returns the number of samples written.
   */
  render(outL: Float32Array, outR: Float32Array, n: number, stems?: Map<StemName, [Float32Array, Float32Array]>, outOffset = 0): number {
    const total = Math.min(n, this.totalSamples - this.position);
    let w = 0;
    while (w < total) {
      if (this.blkRead >= BLOCK) this.computeBlock();
      const take = Math.min(BLOCK - this.blkRead, total - w);
      const o = outOffset + w, r0 = this.blkRead;
      outL.set(this.blkL.subarray(r0, r0 + take), o);
      outR.set(this.blkR.subarray(r0, r0 + take), o);
      if (stems) {
        for (let gi = 0; gi < STEM_ORDER.length; gi++) {
          const st = stems.get(STEM_ORDER[gi]);
          if (!st) continue;
          st[0].set(this.stemL[gi].subarray(r0, r0 + take), o);
          st[1].set(this.stemR[gi].subarray(r0, r0 + take), o);
        }
      }
      this.blkRead += take;
      this.position += take;
      w += take;
    }
    return total;
  }

  /**
   * Render one internal block on a fixed 128-sample grid (independent of how
   * callers chunk their reads), applying the mix trim and the final safety fade.
   */
  private computeBlock(): void {
    const start = this.blockStart;
    this.block(start, BLOCK);
    const gain = this.gainBuf;
    for (let i = 0; i < BLOCK; i++) {
      const s = start + i;
      let f = 1;
      if (s >= this.fadeStart) { const t = (s - this.fadeStart) / this.fadeLen; f = t >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * t); }
      gain[i] = f * this.trim;
    }
    const oL = this.blkL, oR = this.blkR;
    oL.fill(0); oR.fill(0);
    for (let gi = 0; gi < STEM_ORDER.length; gi++) {
      const bl = this.busL[gi], br = this.busR[gi], sl = this.stemL[gi], sr = this.stemR[gi];
      for (let i = 0; i < BLOCK; i++) {
        let a = bl[i] * gain[i], b = br[i] * gain[i];
        if (!(a === a) || !(b === b) || a === Infinity || a === -Infinity || b === Infinity || b === -Infinity) {
          if (start + i < this.totalSamples) this.invalidSamples++;
          a = 0; b = 0;
        }
        sl[i] = a; sr[i] = b;
        oL[i] += a; oR[i] += b;
      }
    }
    this.blockStart += BLOCK;
    this.blkRead = 0;
  }

  private globals(start: number, n: number): Globals {
    const lv = (l: Lane | null, s: number, d: number) => (l ? l.at(s) : d);
    return {
      bright: lv(this.lanes.bright, start + n / 2, 1),
      width: lv(this.lanes.width, start + n / 2, 1),
      delayMul: lv(this.lanes.delay, start + n / 2, 1),
      reverbMul: lv(this.lanes.reverb, start + n / 2, 1),
      masterGain0: dbToLin(lv(this.lanes.master, start, 0)),
      masterGain1: dbToLin(lv(this.lanes.master, start + n, 0)),
    };
  }

  private block(start: number, n: number): void {
    const end = start + n;
    for (const [l, r] of this.bus.values()) { l.fill(0, 0, n); r.fill(0, 0, n); }
    const sb = this.sendBufs;
    for (const b of Object.values(sb)) b.fill(0, 0, n);

    // Dispatch events inside this block, rendering each instrument up to the event.
    const ev = this.ev;
    while (this.evIdx < ev.at.length && ev.at[this.evIdx] < end) {
      const k = this.evIdx++;
      const ch = this.channels[ev.inst[k]];
      if (!ch) continue;
      ch.advance(Math.max(0, ev.at[k] - start));
      ch.synth.trigger({ pitch: ev.pitch[k], vel: ev.vel[k], gateSamples: ev.gate[k], glideMs: ev.glide[k] });
    }
    const g = this.globals(start, n);
    const haveSends = !!this.delay;
    for (let c = 0; c < this.channels.length; c++) {
      const ch = this.channels[c];
      if (!ch) continue;
      const [bl, br] = this.bus.get(this.groupOf[c])!;
      ch.finish(n, start, g, bl, br, haveSends ? sb : null);
    }
    if (!haveSends) return;
    // Effects returns (shared) → 'effects' stem. Delay also feeds the far reverb.
    const [eL, eR] = this.bus.get('effects')!;
    const wet = this.wet;
    const mg = (g.masterGain0 + g.masterGain1) * 0.5;
    this.delay!.setFeedbackMul(0.85 + 0.15 * g.delayMul);
    this.delay!.process(sb.dL, sb.dR, wet.L, wet.R, n);
    const rd = this.returns.delay * mg;
    for (let i = 0; i < n; i++) {
      eL[i] += wet.L[i] * rd; eR[i] += wet.R[i] * rd;
      sb.fL[i] += wet.L[i] * 0.18; sb.fR[i] += wet.R[i] * 0.18;
    }
    this.near!.process(sb.nL, sb.nR, wet.L, wet.R, n);
    const rn = this.returns.near * mg;
    for (let i = 0; i < n; i++) { eL[i] += wet.L[i] * rn; eR[i] += wet.R[i] * rn; }
    this.far!.setDecay(Math.sqrt(Math.max(0.3, g.reverbMul)));
    this.far!.process(sb.fL, sb.fR, wet.L, wet.R, n);
    const rf = this.returns.far * mg;
    for (let i = 0; i < n; i++) { eL[i] += wet.L[i] * rf; eR[i] += wet.R[i] * rf; }
  }

  /** Groups that actually have instruments (plus effects). */
  get activeStems(): StemName[] {
    const set = new Set<StemName>(this.groupOf);
    set.add('effects');
    return STEM_ORDER.filter((g) => set.has(g));
  }
}
