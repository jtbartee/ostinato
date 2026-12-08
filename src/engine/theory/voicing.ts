/**
 * Register-aware voicing and voice leading.
 *
 * For each chord we enumerate candidate voicings (tone subsets × inversions ×
 * spreads × octave placements), score each against musical constraints and pick
 * among the best few with seeded variation (never always the single optimum).
 *
 * Score terms (lower is better):
 *  - total voice movement from the previous voicing, common-tone retention
 *  - top-voice continuity (melodic upper line)
 *  - lower interval limits: close intervals are muddy in low registers
 *  - semitone / minor-ninth clashes (strongly penalised), tritones (mildly)
 *  - span and spacing preference, register centre
 *  - clearance above the bass and avoidance of low doubling of the bass
 *  - clashes with salient melody pitch classes
 *  - fully parallel motion of all voices
 */
import type { Chord, ChordTone } from './chords.ts';
import type { Rng } from '../rng.ts';
import { mod } from './pitch.ts';

export interface VoicingRequest {
  chord: Chord;
  lo: number;
  hi: number;
  minNotes: number;
  maxNotes: number;
  prev: number[] | null;
  /** MIDI note of the concurrent bass line, or null when no bass instrument sounds. */
  bass: number | null;
  /** Allow omitting the root when a bass supports it. */
  allowRootless: boolean;
  /** Salient melody pitch classes in this span. */
  melodyPcs: number[];
  /** Instrument brightness 0..1: bright, dense timbres need wider low spacing. */
  brightness: number;
  /** 0 = close position, 1 = open/spread. */
  spread: number;
}

/**
 * Lower interval limits: lowest MIDI note at which the *lower* note of an
 * adjacent interval still sounds clear (after common orchestration practice).
 */
const LIL: Record<number, number> = { 1: 64, 2: 55, 3: 50, 4: 48, 5: 45, 6: 50, 7: 38, 8: 43, 9: 41, 10: 41, 11: 43 };

function toneSubsets(chord: Chord, maxNotes: number, minNotes: number, rootless: boolean): ChordTone[][] {
  const tones = chord.tones;
  const out: ChordTone[][] = [];
  const seen = new Set<string>();
  const push = (s: ChordTone[]) => {
    if (s.length < Math.min(minNotes, tones.length) || s.length > maxNotes) return;
    const k = s.map((t) => t.role).sort().join(',');
    if (!seen.has(k)) { seen.add(k); out.push(s); }
  };
  push(tones.slice());
  const noFifth = tones.filter((t) => t.role !== 'fifth' || chord.quality === 'power' || chord.quality === 'sus');
  push(noFifth);
  if (rootless) {
    push(tones.filter((t) => t.role !== 'root'));
    push(noFifth.filter((t) => t.role !== 'root'));
  }
  // Reduce to maxNotes by dropping non-essential tones from the top of the stack.
  if (out.length === 0 || out.every((s) => s.length > maxNotes)) {
    const ess = tones.filter((t) => t.essential);
    const rest = tones.filter((t) => !t.essential);
    const s = ess.slice(0, maxNotes);
    for (const r of rest) if (s.length < maxNotes) s.push(r);
    push(s);
  }
  return out;
}

function buildPlacements(pcs: number[], lo: number, hi: number): number[][] {
  const res: number[][] = [];
  const n = pcs.length;
  for (let rot = 0; rot < n; rot++) {
    const order = pcs.slice(rot).concat(pcs.slice(0, rot));
    // Close position anchored at each octave in the window.
    for (let base = lo; base < lo + 24; base++) {
      if (mod(base, 12) !== order[0]) continue;
      const close: number[] = [base];
      for (let i = 1; i < n; i++) {
        let m = close[i - 1] + 1;
        while (mod(m, 12) !== order[i]) m++;
        close.push(m);
      }
      res.push(close);
      if (n >= 3) {
        // drop-2: second voice from top down an octave
        const d2 = close.slice(); d2[n - 2] -= 12; res.push(d2.sort((a, b) => a - b));
        // open: lowest voice down an octave
        const op = close.slice(); op[0] -= 12; res.push(op.sort((a, b) => a - b));
        // spread: alternate voices up an octave
        const sp = close.map((m, i) => (i % 2 === 1 ? m + 12 : m)); res.push(sp.sort((a, b) => a - b));
      }
      if (n >= 4) {
        const d3 = close.slice(); d3[n - 3] -= 12; res.push(d3.sort((a, b) => a - b));
      }
    }
  }
  return res.filter((v) => v[0] >= lo && v[v.length - 1] <= hi && new Set(v).size === v.length);
}

export function movement(a: number[], b: number[]): number {
  if (a.length === b.length) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s;
  }
  let s = 0;
  for (const x of a) {
    let best = 99;
    for (const y of b) best = Math.min(best, Math.abs(x - y));
    s += best;
  }
  return s + 2 * Math.abs(a.length - b.length);
}

export function scoreVoicing(v: number[], req: VoicingRequest): number {
  let score = 0;
  const n = v.length;
  // Pairwise clash analysis.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const iv = v[j] - v[i];
      const ic = iv % 12;
      if (ic === 1) score += iv === 1 ? 30 : 25; // m2 / m9 clusters
      else if (ic === 6) score += 2;
      if (iv === 2) score += v[i] < 60 ? 4 : 1;
    }
  }
  // Lower interval limits on adjacent voices.
  const strict = Math.round(req.brightness * 3);
  for (let i = 0; i < n - 1; i++) {
    const iv = v[i + 1] - v[i];
    const lim = iv < 12 ? LIL[iv] + strict : 0;
    if (lim && v[i] < lim) score += 10 + (lim - v[i]);
  }
  const span = v[n - 1] - v[0];
  if (span > 26) score += (span - 26) * 0.6;
  if (n >= 3 && span < 5) score += 3;
  const avgGap = span / Math.max(1, n - 1);
  const targetGap = 3.5 + req.spread * 4;
  score += Math.abs(avgGap - targetGap) * 0.6;
  const centre = (req.lo + req.hi) / 2;
  const centroid = v.reduce((a, b) => a + b, 0) / n;
  score += Math.abs(centroid - centre) * 0.12;

  if (req.bass !== null) {
    const clearance = req.bass + 10;
    if (v[0] < clearance) score += (clearance - v[0]) * 1.5;
    for (const m of v) if (mod(m - req.bass, 12) === 0 && m < 55) score += 3;
  } else {
    const lowPc = mod(v[0], 12);
    const rootPc = req.chord.bassPc;
    const fifthPc = mod(req.chord.rootPc + 7, 12);
    if (lowPc !== rootPc && lowPc !== fifthPc) score += 1.5;
  }
  for (const mp of req.melodyPcs) {
    for (const m of v) {
      const d = mod(m - mp, 12);
      if (d === 1 || d === 11) score += m >= 60 ? 4 : 2;
    }
  }
  if (req.prev && req.prev.length > 0) {
    const prev = req.prev;
    score += movement(v, prev) * 0.9;
    let common = 0;
    for (const m of v) if (prev.includes(m)) common++;
    score -= common * 1.5;
    const leap = Math.abs(v[n - 1] - prev[prev.length - 1]);
    if (leap > 4) score += (leap - 4) * 0.8;
    if (prev.length === n) {
      const d0 = v[0] - prev[0];
      if (d0 !== 0 && v.every((m, i) => m - prev[i] === d0)) score += 3;
    }
  }
  return score;
}

export function candidateVoicings(req: VoicingRequest): number[][] {
  const rootless = req.allowRootless && req.bass !== null;
  const subsets = toneSubsets(req.chord, req.maxNotes, req.minNotes, rootless);
  const all: number[][] = [];
  const seen = new Set<string>();
  for (const s of subsets) {
    const pcs = s.map((t) => t.pc);
    for (const v of buildPlacements(pcs, req.lo, req.hi)) {
      const k = v.join(',');
      if (!seen.has(k)) { seen.add(k); all.push(v); }
    }
  }
  return all;
}

/** Choose a voicing: score all candidates, pick among the best few with seeded weights. */
export function chooseVoicing(req: VoicingRequest, rng: Rng): number[] {
  let cands = candidateVoicings(req);
  if (cands.length === 0) {
    // Widen the window and retry once before falling back to a plain triad.
    cands = candidateVoicings({ ...req, lo: req.lo - 5, hi: req.hi + 7, minNotes: 2 });
  }
  if (cands.length === 0) {
    const r = req.lo + mod(req.chord.rootPc - req.lo, 12);
    return req.chord.tones.slice(0, 3).map((t) => r + t.iv).sort((a, b) => a - b);
  }
  const scored = cands.map((v) => ({ v, s: scoreVoicing(v, req) })).sort((a, b) => a.s - b.s || a.v[0] - b.v[0]);
  const best = scored[0].s;
  const pool = scored.filter((c) => c.s <= best + 3).slice(0, 4);
  return rng.weighted(pool.map((c) => [c.v, 1 / (1 + c.s - best)] as const));
}
