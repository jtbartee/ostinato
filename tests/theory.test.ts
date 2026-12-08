import { describe, it, expect } from 'vitest';
import { Scale, SCALES, SCALE_IDS } from '../src/engine/theory/scales.ts';
import { buildChord, CHORD_KINDS, chordPcs, relationToChord } from '../src/engine/theory/chords.ts';
import { chooseVoicing, candidateVoicings } from '../src/engine/theory/voicing.ts';
import { midiToFreq, midiToFreqExact, mod } from '../src/engine/theory/pitch.ts';
import { Rng } from '../src/engine/rng.ts';

describe('pitch', () => {
  it('A4 = 440 Hz and 12-TET', () => {
    expect(midiToFreq(69)).toBe(440);
    expect(midiToFreq(81)).toBeCloseTo(880, 9);
    expect(midiToFreq(60)).toBeCloseTo(261.6255653, 6);
  });
  it('deterministic frequency helper matches Math.pow to 1e-12 relative', () => {
    for (let m = 12; m < 120; m++) expect(Math.abs(midiToFreqExact(m) / midiToFreq(m) - 1)).toBeLessThan(1e-12);
  });
});

describe('scales', () => {
  it('have the documented interval sets', () => {
    expect(SCALES.ionian.intervals).toEqual([0, 2, 4, 5, 7, 9, 11]);
    expect(SCALES.aeolian.intervals).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(SCALES.dorian.intervals).toEqual([0, 2, 3, 5, 7, 9, 10]);
    expect(SCALES.mixolydian.intervals).toEqual([0, 2, 4, 5, 7, 9, 10]);
    expect(SCALES.lydian.intervals).toEqual([0, 2, 4, 6, 7, 9, 11]);
    expect(SCALES.majorPentatonic.intervals).toEqual([0, 2, 4, 7, 9]);
    expect(SCALES.minorPentatonic.intervals).toEqual([0, 3, 5, 7, 10]);
  });
  it('degree ↔ MIDI round-trips in every key', () => {
    for (const id of SCALE_IDS) for (let root = 0; root < 12; root++) {
      const s = new Scale(root, id);
      for (let d = -20; d <= 20; d++) expect(s.midiToDegree(s.degreeToMidi(d))).toBe(d);
    }
  });
  it('pentatonic scales name a heptatonic harmonic parent containing them', () => {
    for (const id of ['majorPentatonic', 'minorPentatonic'] as const) {
      for (const parent of SCALES[id].parents!) {
        const p = new Scale(0, parent), m = new Scale(0, id);
        for (const pc of m.pitchClasses()) expect(p.containsPc(pc)).toBe(true);
      }
    }
  });
});

describe('chords', () => {
  it('diatonic chords stay in the scale and keep a perfect fifth (except quartal)', () => {
    for (const id of SCALE_IDS.filter((x) => SCALES[x].intervals.length === 7)) {
      const s = new Scale(2, id);
      for (let d = 0; d < 7; d++) for (const k of CHORD_KINDS) {
        const c = buildChord(s, d, k);
        if (!c) continue;
        for (const pc of chordPcs(c)) expect(s.containsPc(pc)).toBe(true);
        if (k !== 'quartal') expect(c.tones.some((t) => t.role === 'fifth' && mod(t.pc - c.rootPc, 12) === 7)).toBe(true);
      }
    }
  });
  it('never builds a ♭9 extension or an 11 over a major third', () => {
    for (const id of SCALE_IDS.filter((x) => SCALES[x].intervals.length === 7)) {
      const s = new Scale(0, id);
      for (let d = 0; d < 7; d++) for (const k of CHORD_KINDS) {
        const c = buildChord(s, d, k);
        if (!c) continue;
        const ninth = c.tones.find((t) => t.role === 'ninth');
        if (ninth) expect(mod(ninth.pc - c.rootPc, 12)).not.toBe(1);
        const third = c.tones.find((t) => t.role === 'third');
        const eleventh = c.tones.find((t) => t.role === 'eleventh');
        if (eleventh && third) expect(mod(third.pc - c.rootPc, 12)).toBe(3);
      }
    }
  });
  it('classifies pitch classes against a chord', () => {
    const c = buildChord(new Scale(0, 'ionian'), 0, 'seventh')!; // Cmaj7
    expect(relationToChord(0, c)).toBe('chord');
    expect(relationToChord(4, c)).toBe('chord');
    expect(relationToChord(1, c)).toBe('avoid'); // ♭9 above the root
    expect(relationToChord(2, c)).toBe('tension'); // 9th
    expect(relationToChord(6, c)).toBe('foreign'); // ♯11 is not offered as a tension here
  });
});

describe('voicing', () => {
  const s = new Scale(9, 'aeolian');
  it('respects range, note counts and avoids low semitone clashes', () => {
    const rng = new Rng('voicing-test');
    let prev: number[] | null = null;
    for (let d = 0; d < 7; d++) {
      const chord = buildChord(s, d, 'seventh') ?? buildChord(s, d, 'triad');
      if (!chord) continue; // the diminished degree has no perfect fifth, so no chord is offered
      const v = chooseVoicing({ chord, lo: 48, hi: 79, minNotes: 3, maxNotes: 4, prev, bass: 33, allowRootless: false, melodyPcs: [], brightness: 0.5, spread: 0.5 }, rng);
      expect(v.length).toBeGreaterThanOrEqual(3);
      expect(v.length).toBeLessThanOrEqual(4);
      for (const m of v) { expect(m).toBeGreaterThanOrEqual(48); expect(m).toBeLessThanOrEqual(79); }
      const sorted = v.slice().sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) {
        // No minor/major seconds between the lowest voices below C4.
        if (sorted[i] < 60) expect(sorted[i] - sorted[i - 1]).toBeGreaterThan(2);
      }
      for (const m of v) expect(chordPcs(chord)).toContain(mod(m, 12));
      prev = v;
    }
  });
  it('offers several candidates (not a single fixed answer)', () => {
    const chord = buildChord(s, 0, 'ninth') ?? buildChord(s, 0, 'seventh')!;
    expect(candidateVoicings({ chord, lo: 50, hi: 84, minNotes: 3, maxNotes: 5, prev: null, bass: null, allowRootless: true, melodyPcs: [], brightness: 0.5, spread: 0.5 }).length).toBeGreaterThan(4);
  });
});
