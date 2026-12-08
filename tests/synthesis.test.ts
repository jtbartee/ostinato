import { describe, it, expect } from 'vitest';
import { FAMILIES, KITS } from '../src/engine/families.ts';
import { Rng } from '../src/engine/rng.ts';
import { SynthInstrument } from '../src/synth/instrument.ts';
import type { InstrumentSpec } from '../src/engine/types.ts';
import { midiToFreq } from '../src/engine/theory/pitch.ts';

const SR = 48000;
function spec(fam: string, patchOverride: Record<string, number> = {}): InstrumentSpec {
  const d = FAMILIES[fam];
  const ctx = { warmth: 0.5, brightness: 0.5, detune: 0.5, tape: 0.5, psychedelia: 0.5, tempo: 110, dust: 0.3 };
  return {
    id: fam, index: 0, family: fam, label: fam, algo: d.algo, role: 'motif', group: 'motif', register: [36, 96], poly: d.poly,
    patch: { ...d.patch(new Rng('p' + fam), ctx), ...patchOverride }, pan: 0, width: 0.5, distance: 0.3, sends: { delay: 0, near: 0, far: 0 },
    inserts: { chorus: 0, phaser: 0, tape: 0, autopan: 0, drive: 0 }, eq: { hpf: 30, lpf: 16000, lowShelfDb: 0, presenceDb: 0, airDb: 0 },
    humanize: { feelMs: 0, jitterMs: 0, velJitter: 0 }, mixOffset: 0, gainDb: 0, priority: 1,
  };
}
function render(s: InstrumentSpec, notes: { at: number; pitch: number; len: number }[], seconds: number): Float32Array {
  const inst = new SynthInstrument(s, new Rng('v' + s.family), 128);
  const N = Math.round(seconds * SR), out = new Float32Array(N), bl = new Float32Array(128), br = new Float32Array(128);
  let k = 0;
  for (let b = 0; b < N; b += 128) {
    bl.fill(0); br.fill(0);
    while (k < notes.length && notes[k].at < b + 128) { inst.trigger({ pitch: notes[k].pitch, vel: 0.8, gateSamples: notes[k].len, glideMs: 0 }); k++; }
    inst.render(bl, br, 0, 128);
    out.set(bl.subarray(0, Math.min(128, N - b)), b);
  }
  return out;
}
/** Frequency by autocorrelation with parabolic refinement, restricted to a band around `expect`. */
function pitch(x: Float32Array, start: number, n: number, expectHz: number): number {
  const lo = Math.floor(SR / (expectHz * 1.3)), hi = Math.ceil(SR / (expectHz / 1.3));
  let best = -Infinity, bl = lo;
  const ac = (l: number) => { let s = 0; for (let i = start; i < start + n; i++) s += x[i] * x[i + l]; return s; };
  const vals = new Map<number, number>();
  for (let l = lo - 1; l <= hi + 1; l++) vals.set(l, ac(l));
  for (let l = lo; l <= hi; l++) if (vals.get(l)! > best) { best = vals.get(l)!; bl = l; }
  const a = vals.get(bl - 1)!, b = vals.get(bl)!, c = vals.get(bl + 1)!;
  return SR / (bl + (a - c) / (2 * (a - 2 * b + c)));
}

describe('voice pitch accuracy (drift, vibrato and detune disabled)', () => {
  const still = { drift: 0, vibDepth: 0, detune: 0, sub: 0, tremDepth: 0, shimmerDepth: 0, wobble: 0, stretch: 0, glide: 0 };
  for (const fam of ['softLead', 'velvetBass', 'fmMelody', 'resonantPluck', 'electricRoot', 'warmMallet', 'velvetKeys', 'breathFlute', 'voxFormant']) {
    it(`${fam} is within ±3 cents`, () => {
      const s = spec(fam, still);
      const midi = FAMILIES[fam].category === 'bass' ? 40 : 64;
      const x = render(s, [{ at: 0, pitch: midi, len: SR }], 0.6);
      const f = pitch(x, 2400, 9600, midiToFreq(midi));
      expect(Math.abs(1200 * Math.log2(f / midiToFreq(midi)))).toBeLessThan(3);
    });
  }
});

describe('every family and kit renders finite, bounded audio and releases its voices', () => {
  for (const fam of Object.keys(FAMILIES)) {
    it(fam, () => {
      const s = spec(fam);
      // Note length covers the family's attack so slow swells (e.g. Vapor) reach full level.
      const len = Math.max(3000, Math.round(((s.patch.aA ?? 0) + (s.patch.fA ?? 0) * 0.2) * SR * 1.2));
      const notes = Array.from({ length: 24 }, (_, i) => ({ at: i * 2400, pitch: 48 + ((i * 7) % 24), len }));
      const x = render(s, notes, 8 + len / SR + (s.patch.aR ?? 0) * 6 + (s.patch.decay ?? 0));
      let pk = 0;
      for (const v of x) { expect(Number.isFinite(v)).toBe(true); pk = Math.max(pk, Math.abs(v)); }
      expect(pk).toBeGreaterThan(1e-3);
      expect(pk).toBeLessThan(8);
    });
  }
  for (const k of Object.keys(KITS)) {
    it(`kit ${k}`, () => {
      const s = spec('softLead'); s.algo = 'drum'; s.kit = KITS[k].build(new Rng(k)); s.poly = 8;
      const inst = new SynthInstrument(s, new Rng('kv' + k), 128);
      const bl = new Float32Array(128), br = new Float32Array(128);
      let pk = 0;
      for (let b = 0; b < SR * 2; b += 128) {
        if (b % 6144 === 0 && b < SR) inst.trigger({ pitch: (b / 6144) % s.kit.length, vel: 0.9, gateSamples: 2400, glideMs: 0 });
        bl.fill(0); br.fill(0); inst.render(bl, br, 0, 128);
        for (let i = 0; i < 128; i++) { expect(Number.isFinite(bl[i])).toBe(true); pk = Math.max(pk, Math.abs(bl[i])); }
      }
      expect(pk).toBeGreaterThan(1e-3);
      expect(inst.activeVoices).toBe(0);
    });
  }
});
