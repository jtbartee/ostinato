/**
 * A playable instrument: a voice pool for one InstrumentSpec.
 *
 * Allocation: free voice → quietest releasing voice → oldest voice. When more
 * than `poly` voices are gated, the oldest gated voice is faded out in ~6 ms
 * (never cut). Monophonic leads/basses reuse one voice so envelopes continue
 * from their current level (legato, optional glide) without clicks. Re-striking
 * a ringing modal bar / string / percussion piece damps the previous strike.
 */
import type { Rng } from '../engine/rng.ts';
import type { InstrumentSpec } from '../engine/types.ts';
import { Voice } from './voice.ts';
import {
  SubtractiveVoice, FmVoice, AdditiveVoice, ModalVoice, KarplusVoice, BreathVoice, FormantVoice, GrainVoice, NoiseBedVoice,
} from './tonal.ts';
import { DrumVoice } from './drums.ts';
import { midiToFreq } from '../engine/theory/pitch.ts';
import { SR } from '../dsp/core.ts';

export interface Trigger { pitch: number; vel: number; gateSamples: number; glideMs: number }

const LEGATO_ALGOS = new Set(['subtractive', 'fm', 'breath', 'formant']);
const CHOKE_ALGOS = new Set(['modal', 'karplus']);

export function createVoice(spec: InstrumentSpec, rng: Rng): Voice {
  const p = spec.patch;
  switch (spec.algo) {
    case 'subtractive': return new SubtractiveVoice(rng, p);
    case 'fm': return new FmVoice(rng, p);
    case 'additive': return new AdditiveVoice(rng, p);
    case 'modal': return new ModalVoice(rng, p);
    case 'karplus': return new KarplusVoice(rng, p);
    case 'breath': return new BreathVoice(rng, p);
    case 'formant': return new FormantVoice(rng, p);
    case 'grain': return new GrainVoice(rng, p);
    case 'noiseBed': return new NoiseBedVoice(rng, p);
    case 'drum': return new DrumVoice(rng, spec.kit ?? []);
  }
}

export class SynthInstrument {
  readonly spec: InstrumentSpec;
  readonly voices: Voice[];
  private mono: boolean;
  private order = 0;
  private tmp: Float32Array;
  private rng: Rng;
  constructor(spec: InstrumentSpec, rng: Rng, blockSize: number) {
    this.spec = spec;
    this.rng = rng;
    this.mono = spec.poly <= 1 && LEGATO_ALGOS.has(spec.algo);
    const n = this.mono ? 1 : spec.algo === 'drum' ? 16 : Math.min(28, spec.poly * 2 + 2);
    this.voices = Array.from({ length: n }, () => createVoice(spec, rng));
    this.tmp = new Float32Array(blockSize);
  }

  trigger(t: Trigger): void {
    const spec = this.spec;
    const isDrum = spec.algo === 'drum';
    const freq = isDrum ? 0 : midiToFreq(t.pitch);
    let v: Voice;
    let legato = false;
    if (this.mono) {
      v = this.voices[0];
      legato = v.sounding && v.gated;
      if (!legato && v.sounding) legato = v.level > 0.05; // overlapping release: continue smoothly
    } else {
      if (isDrum || CHOKE_ALGOS.has(spec.algo)) {
        const piece = isDrum ? spec.kit?.[t.pitch] : undefined;
        const choke = !isDrum || (piece && piece.type !== 'kick' && piece.type !== 'tom');
        if (choke) for (const x of this.voices) if (x.sounding && x.key === t.pitch) x.kill();
      }
      const gated = this.voices.filter((x) => x.sounding && x.gated);
      if (!isDrum && gated.length >= spec.poly) {
        gated.sort((a, b) => a.order - b.order);
        for (let i = 0; i <= gated.length - spec.poly; i++) gated[i].kill();
      }
      v = this.voices.find((x) => !x.sounding) ?? this.steal();
      // Spread poly voices gently across the stereo field by register.
      const pos = isDrum ? (spec.kit?.[t.pitch]?.pan ?? 0) : Math.max(-1, Math.min(1, ((t.pitch - 66) / 24) * spec.width * 0.7 + (this.rng.next() - 0.5) * 0.3 * spec.width));
      const a = (pos + 1) * 0.25 * Math.PI;
      v.panL = Math.cos(a); v.panR = Math.sin(a);
    }
    v.order = this.order++;
    v.trigger({ freq, vel: t.vel, gateSamples: t.gateSamples, glideSec: legato ? t.glideMs / 1000 : 0, legato, key: t.pitch });
  }

  private steal(): Voice {
    let best: Voice | null = null;
    for (const x of this.voices) if (!x.gated && (!best || x.level < best.level)) best = x;
    if (best) return best;
    return this.voices.reduce((a, b) => (a.order < b.order ? a : b));
  }

  /** Render samples [from, to) and add into L/R. Returns true if anything sounded. */
  render(L: Float32Array, R: Float32Array, from: number, to: number): boolean {
    let any = false;
    const tmp = this.tmp;
    for (const v of this.voices) {
      if (!v.sounding && !v.gated) continue;
      v.render(tmp, from, to);
      const gl = v.panL, gr = v.panR;
      for (let i = from; i < to; i++) { const s = tmp[i]; L[i] += s * gl; R[i] += s * gr; }
      any = true;
    }
    return any;
  }

  get activeVoices(): number { return this.voices.reduce((n, v) => n + (v.sounding ? 1 : 0), 0); }
}

export const MS_TO_SAMPLES = SR / 1000;
