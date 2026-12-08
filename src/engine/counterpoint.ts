/**
 * Counterpoint: a secondary line composed *against* the primary motif.
 *
 * Onsets favour moments where the primary rests or sustains (rhythmic
 * complementarity). Pitches are scored against the chord in force and the
 * primary pitch sounding at that instant: imperfect consonances (3rds, 6ths) are
 * preferred, seconds/sevenths and unisons avoided, parallel perfect intervals
 * penalised, contrary and stepwise motion rewarded. The result is itself a
 * repeating motif with its own identity.
 */
import type { Rng } from './rng.ts';
import type { Meter, Motif, MotifNote, Progression } from './types.ts';
import type { Scale } from './theory/scales.ts';
import { relationToChord } from './theory/chords.ts';
import { chordAt } from './harmony.ts';
import { metricWeights } from './rhythm.ts';
import { mod } from './theory/pitch.ts';

export function primaryDegreeAt(primary: Motif, step: number): { deg: number; onset: boolean } | null {
  const s = mod(step, primary.cycleSteps);
  let found: MotifNote | null = null;
  for (const n of primary.notes) if (n.step <= s && n.step + n.dur > s) found = n;
  if (!found) return null;
  return { deg: found.deg, onset: found.step === s };
}

export function generateCounterMotif(primary: Motif, prog: Progression, scale: Scale, meter: Meter, rng: Rng): Motif | null {
  // Harmony-relative primaries (arpeggios, bass figures) are skipped below: the
  // counter-line is then composed against the chord tones alone.
  const spb = meter.stepsPerBar;
  const cycle = prog.totalBars <= 4 ? Math.max(spb, Math.round(prog.totalBars * spb)) : 2 * spb;
  const W = metricWeights(meter);
  const primaryCount = Math.max(2, Math.round((primary.notes.length * cycle) / primary.cycleSteps));
  const nNotes = Math.max(2, Math.min(10, Math.round(primaryCount * rng.range(0.35, 0.65))));
  // Candidate onsets: steps without a primary onset, weighted toward primary rests.
  const cand: Array<readonly [number, number]> = [];
  for (let s = 0; s < cycle; s++) {
    const p = primary.pitchMode === 'scale' ? primaryDegreeAt(primary, s) : null;
    if (p?.onset) continue;
    const w = W[s % spb];
    const restBonus = p ? 0.6 : 1.4;
    cand.push([s, (0.2 + w) * restBonus]);
  }
  const onsets: number[] = [];
  for (let i = 0; i < nNotes && cand.length; i++) {
    const s = rng.weighted(cand.filter(([x]) => onsets.every((o) => Math.abs(o - x) >= 2)).length
      ? cand.filter(([x]) => onsets.every((o) => Math.abs(o - x) >= 2)) : cand);
    onsets.push(s);
    const k = cand.findIndex(([x]) => x === s);
    if (k >= 0) cand.splice(k, 1);
  }
  onsets.sort((a, b) => a - b);
  if (onsets.length < 2) return null;

  const notes: MotifNote[] = [];
  let prevDeg = -scale.size + rng.int(0, 4); // start roughly an octave under the primary
  let prevPrimary: number | null = null;
  for (let i = 0; i < onsets.length; i++) {
    const s = onsets[i];
    const chord = chordAt(prog, s / spb).slot.chord;
    const p = primary.pitchMode === 'scale' ? primaryDegreeAt(primary, s) : null;
    const pm = p ? scale.degreeToMidi(p.deg) : null;
    const options: Array<readonly [number, number]> = [];
    for (let d = prevDeg - 4; d <= prevDeg + 4; d++) {
      const m = scale.degreeToMidi(d);
      let score = 1;
      const rel = relationToChord(mod(m, 12), chord);
      score += rel === 'chord' ? 2 : rel === 'tension' ? 1 : rel === 'avoid' ? -5 : -2;
      if (pm !== null) {
        const iv = mod(pm - m, 12);
        if (iv === 3 || iv === 4 || iv === 8 || iv === 9) score += 2;
        else if (iv === 7) score += 0.8;
        else if (iv === 0) score -= 1.5;
        else if (iv === 1 || iv === 2 || iv === 10 || iv === 11) score -= 3;
        else if (iv === 6) score -= 2;
        if (m >= pm) score -= 2; // stay beneath the primary to keep voices distinct
        if (prevPrimary !== null && notes.length) {
          const prevM = scale.degreeToMidi(notes[notes.length - 1].deg);
          const prevIv = mod(prevPrimary - prevM, 12);
          if ((iv === 7 || iv === 0) && prevIv === iv) score -= 3; // parallel perfect intervals
          const dirP = Math.sign(pm - prevPrimary);
          const dirC = Math.sign(m - prevM);
          if (dirP !== 0 && dirC === -dirP) score += 1; // contrary motion
        }
      }
      const step = Math.abs(d - prevDeg);
      score += step === 1 ? 1 : step === 2 ? 0.5 : step === 0 ? -0.3 : -0.8;
      options.push([d, Math.max(0.01, score + 4)]);
    }
    const best = options.slice().sort((a, b) => b[1] - a[1]).slice(0, 3);
    const deg = rng.weighted(best.map(([d, w]) => [d, w * w] as const));
    const next = i + 1 < onsets.length ? onsets[i + 1] : cycle;
    notes.push({ step: s, dur: Math.max(1, Math.round((next - s) * rng.range(0.6, 0.95) * 4) / 4), deg, vel: 0.5 + W[s % spb] * 0.3 });
    prevDeg = deg;
    if (pm !== null) prevPrimary = pm;
  }
  return { id: 'MC', parent: primary.id, kind: 'phrase', pitchMode: 'scale', cycleSteps: cycle, notes, lineage: ['counterpoint'], similarity: 0 };
}
