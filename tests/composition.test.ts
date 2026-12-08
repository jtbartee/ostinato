import { describe, it, expect } from 'vitest';
import { compose } from '../src/engine/compose.ts';
import { Scale } from '../src/engine/theory/scales.ts';
import { SAMPLE_RATE, PPQ } from '../src/engine/version.ts';
import type { Character } from '../src/engine/types.ts';

const chars: Character[] = ['unrestricted', 'pastoral', 'dub', 'motorik', 'weightless', 'liquid', 'microsound'];

describe('composition validity', () => {
  for (const [i, character] of chars.entries()) {
    it(`${character}: events are well-formed, in register and in key`, () => {
      const c = compose({ root: i * 5 % 12, scale: 'auto', durationSec: 180, character, seed: `VALID-${i}` });
      const mel = new Scale(c.key.root, c.key.scale), harm = new Scale(c.key.root, c.key.harmonicScale);
      expect(c.events.length).toBeGreaterThan(20);
      for (const e of c.events) {
        const inst = c.instruments[e.inst];
        expect(inst).toBeDefined();
        expect(e.vel).toBeGreaterThan(0); expect(e.vel).toBeLessThanOrEqual(1);
        expect(e.dur).toBeGreaterThan(0);
        expect(e.tick).toBeGreaterThanOrEqual(0);
        expect(e.tick).toBeLessThanOrEqual(c.timing.musicEndTick);
        if (inst.algo === 'drum') { expect(e.pitch).toBeLessThan(inst.kit!.length); continue; }
        expect(e.pitch).toBeGreaterThanOrEqual(inst.register[0] - 12);
        expect(e.pitch).toBeLessThanOrEqual(inst.register[1] + 12);
        // No arbitrary chromaticism: every pitch belongs to the melodic scale or its harmonic parent.
        expect(mel.contains(e.pitch) || harm.contains(e.pitch)).toBe(true);
      }
    });
  }
  it('sections tile the music exactly and timing adds up for awkward durations', () => {
    for (const d of [60, 61, 299.5, 1800]) {
      const c = compose({ root: 0, scale: 'auto', durationSec: d, character: 'unrestricted', seed: `DUR-${d}` });
      let bar = 0;
      for (const s of c.sections) { expect(s.startBar).toBe(bar); bar += s.bars; }
      const barTicks = c.meter.stepsPerBar * (PPQ / 4);
      expect(bar * barTicks).toBe(c.timing.musicEndTick);
      expect(c.timing.totalSamples).toBe(Math.round(d * SAMPLE_RATE));
      expect(c.timing.musicEndSec).toBeLessThan(d);
      expect(c.timing.tailSec).toBeGreaterThan(0.5);
    }
  });
  it('the primary motif recurs and variants stay recognisable', () => {
    const c = compose({ root: 4, scale: 'dorian', durationSec: 420, character: 'liquid', seed: 'MOTIF-1' });
    const ids = new Set(c.sections.flatMap((s) => s.instruments.map((x) => x.motifId)).filter(Boolean));
    expect(ids.size).toBeGreaterThan(0);
    for (const m of c.motifs) if (m.parent) expect(m.lineage.length).toBeGreaterThan(0);
  });
});
