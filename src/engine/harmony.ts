/**
 * Harmonic material.
 *
 * Six strategies, chosen by the DNA:
 *   stasis       one chord sustained, colour changes only
 *   oscillation  tonic ↔ the mode's characteristic chord (Dorian IV, Mixolydian ♭VII, Lydian II…)
 *   cycle        3–4 chord loop from a Markov process scored by root motion, common tones and modal colour
 *   descent      stepwise-descending bass realised with inversions where a root-position chord is unavailable
 *   drift        long, slow progression favouring common tones (progressive development)
 *   pedalPoint   upper harmony moves over a sustained tonic or dominant pedal
 * Every composition also receives a contrasting progression (reharmonisation or
 * modal excursion) and a resolution progression used by endings.
 */
import type { Rng, SeedStreams } from './rng.ts';
import type { MusicalDNA, Progression, ChordSlot } from './types.ts';
import { Scale, type ScaleId } from './theory/scales.ts';
import { buildChord, chordPcs, romanNumeral, withBass, type Chord, type ChordKind } from './theory/chords.ts';
import { mod } from './theory/pitch.ts';

/** Degrees carrying each mode's characteristic colour (in addition to the tonic, degree 0). */
const MODE_COLOUR: Record<ScaleId, number[]> = {
  ionian: [3, 5, 1, 4],
  aeolian: [5, 6, 3, 2],
  dorian: [3, 6, 1, 2],
  mixolydian: [6, 3, 4],
  lydian: [1, 4, 2],
  majorPentatonic: [3, 5],
  minorPentatonic: [3, 6],
};

const KIND_LEVEL: Record<ChordKind, number> = {
  fifth: 0, triad: 1, sus2: 1, sus4: 1, quartal: 2, add9: 2, six: 2, seventh: 2, nineSus4: 3, ninth: 3, sixNine: 3, eleventh: 3,
};

function kindWeights(complexity: number): Array<readonly [ChordKind, number]> {
  const c = complexity;
  return [
    ['triad', 2 * (1 - c) + 0.2], ['add9', 1.4], ['sus2', 0.9], ['sus4', 0.7], ['fifth', 0.35 * (1 - c)],
    ['seventh', 1 + c], ['six', 0.5 + 0.5 * c], ['ninth', 2.2 * c], ['sixNine', c], ['eleventh', 1.6 * c],
    ['nineSus4', 0.8 * c], ['quartal', 0.35 + 0.4 * c],
  ];
}

export class HarmonyContext {
  readonly scale: Scale;
  readonly sharps: boolean;
  readonly complexity: number;
  constructor(root: number, harmonicScale: ScaleId, complexity: number, sharps: boolean) {
    this.scale = new Scale(root, harmonicScale);
    this.sharps = sharps;
    this.complexity = complexity;
  }
  chord(degree: number, kind: ChordKind): Chord | null {
    return buildChord(this.scale, degree, kind, this.sharps);
  }
  /** Is a degree usable as a chord root at all (perfect fifth above)? */
  usable(degree: number): boolean {
    return this.chord(degree, 'triad') !== null;
  }
  pickChord(degree: number, rng: Rng, bias: number = this.complexity): Chord | null {
    const opts = kindWeights(bias)
      .map(([k, w]) => [this.chord(degree, k), w] as const)
      .filter(([c]) => c !== null) as Array<readonly [Chord, number]>;
    if (opts.length === 0) return null;
    // Soften high-tension choices (dominant sevenths etc.) for this aesthetic.
    return rng.weighted(opts.map(([c, w]) => [c, w / (1 + c.tension * 0.8)] as const));
  }
  /** Recolour a chord toward a richer (level>0) or plainer (level<0) variant on the same degree. */
  recolour(c: Chord, delta: number, rng: Rng): Chord {
    const target = KIND_LEVEL[c.kind] + delta;
    const opts: Chord[] = [];
    for (const k of Object.keys(KIND_LEVEL) as ChordKind[]) {
      if (KIND_LEVEL[k] !== target) continue;
      const nc = this.chord(c.degree, k);
      if (nc && nc.tension <= c.tension + 1) opts.push(nc);
    }
    if (opts.length === 0) return c;
    const pick = rng.pick(opts);
    return c.bassPc !== c.rootPc && chordPcs(pick).includes(c.bassPc) ? withBass(pick, c.bassPc, this.sharps) : pick;
  }
  slot(c: Chord, bars: number): ChordSlot {
    return { chord: c, bars, roman: romanNumeral(this.scale, c) };
  }
}

function transitionScore(h: HarmonyContext, a: number, b: number, colour: number[]): number {
  if (!h.usable(b)) return 0;
  const motion = mod(b - a, 7);
  let s = motion === 0 ? 0.03 : motion === 3 || motion === 4 ? 1 : motion === 2 || motion === 5 ? 0.85 : 0.7;
  if (colour.includes(b)) s *= 1.45;
  const ta = h.chord(a, 'triad');
  const tb = h.chord(b, 'triad');
  if (ta && tb) {
    const shared = chordPcs(ta).filter((p) => chordPcs(tb).includes(p)).length;
    s *= 1 + 0.15 * shared;
  }
  return s;
}

function rhythmPattern(n: number, base: number, rng: Rng): number[] {
  const b = Math.max(1, base);
  switch (n) {
    case 1: return [rng.pick([4, 8])];
    case 2: return rng.weighted([[[b, b], 4], [[b * 1.5, b * 0.5], b >= 2 ? 1.5 : 0], [[b * 2, b * 2], 1]] as const).slice();
    case 3: return rng.weighted([[[b, b, b * 2], 3], [[b * 2, b, b], 2], [[b, b, b], 1.2]] as const).slice();
    case 4: return rng.weighted([[[b, b, b, b], 4], [[b * 2, b, b * 2, b], 0.8], [[b, b, b * 2, b * 2], 0.8]] as const).slice();
    default: return new Array(n).fill(b);
  }
}

function makeProgression(id: string, strategy: Progression['strategy'], h: HarmonyContext, chords: Chord[], bars: number[]): Progression {
  const slots = chords.map((c, i) => h.slot(c, bars[i]));
  return { id, strategy, chords: slots, totalBars: bars.reduce((a, b) => a + b, 0) };
}

function markovLoop(h: HarmonyContext, rng: Rng, len: number, start: number, colour: number[], commonToneWeight = 1, closeToTonic = true): number[] {
  const degs = [start];
  for (let i = 1; i < len; i++) {
    const prev = degs[i - 1];
    const cand: Array<readonly [number, number]> = [];
    for (let d = 0; d < 7; d++) {
      if (degs.includes(d) && !(d === 0 && i === len - 1 && !closeToTonic)) continue;
      let s = transitionScore(h, prev, d, colour);
      if (commonToneWeight > 1) s = s * s; // sharpen preference for smooth, common-tone motion
      if (i === len - 1 && closeToTonic) s *= 0.4 + transitionScore(h, d, start, colour);
      cand.push([d, s]);
    }
    degs.push(rng.weighted(cand));
  }
  return degs;
}

export function generateProgressions(dna: MusicalDNA, streams: SeedStreams, sharps: boolean): Progression[] {
  const rng = streams.get('harmony', 'progressions');
  const h = new HarmonyContext(dna.root, dna.harmonicScale, dna.harmonic.complexity, sharps);
  const colour = MODE_COLOUR[dna.harmonicScale].filter((d) => h.usable(d));
  const base = dna.harmonic.barsPerChord;
  const tonic = (bias = h.complexity) => h.pickChord(0, rng, bias) ?? h.chord(0, 'triad')!;
  const out: Progression[] = [];

  let primary: Progression;
  switch (dna.harmonic.strategy) {
    case 'stasis': {
      const t = tonic();
      primary = makeProgression('P0', 'stasis', h, [t], [rng.pick([4, 4, 8])]);
      break;
    }
    case 'oscillation': {
      const other = rng.pick(colour.length ? colour : [3]);
      const a = tonic();
      const b = h.pickChord(other, rng) ?? h.chord(other, 'triad')!;
      primary = makeProgression('P0', 'oscillation', h, [a, b], rhythmPattern(2, base, rng));
      break;
    }
    case 'cycle': {
      const len = rng.weighted([[3, 1.5], [4, 3]] as const);
      const degs = markovLoop(h, rng, len, 0, colour);
      const chords = degs.map((d) => h.pickChord(d, rng) ?? h.chord(d, 'triad')!);
      primary = makeProgression('P0', 'cycle', h, chords, rhythmPattern(len, base, rng));
      break;
    }
    case 'descent': {
      const len = rng.weighted([[3, 1], [4, 3], [5, 0.6]] as const);
      const chords: Chord[] = [];
      for (let i = 0; i < len; i++) {
        const bassDeg = mod(-i, 7);
        const bassPc = mod(h.scale.degreeToMidi(bassDeg), 12);
        let c: Chord | null = h.usable(bassDeg) ? h.pickChord(bassDeg, rng) : null;
        if (!c || rng.chance(0.3)) {
          // Inversion: a chord with the bass pitch class as its third or fifth.
          const opts: Chord[] = [];
          for (let d = 0; d < 7; d++) {
            const tc = h.chord(d, rng.pick(['triad', 'add9', 'seventh'] as ChordKind[])) ?? h.chord(d, 'triad');
            if (tc && d !== bassDeg && chordPcs(tc).includes(bassPc)) opts.push(withBass(tc, bassPc, sharps));
          }
          if (opts.length) c = rng.pick(opts);
        }
        chords.push(c ?? h.chord(0, 'triad')!);
      }
      primary = makeProgression('P0', 'descent', h, chords, rhythmPattern(len, base, rng));
      break;
    }
    case 'drift': {
      const len = rng.int(5, 7);
      const degs = markovLoop(h, rng, len, 0, colour, 1.6, rng.chance(0.6));
      const chords = degs.map((d) => h.pickChord(d, rng, Math.min(1, h.complexity + 0.15)) ?? h.chord(d, 'triad')!);
      primary = makeProgression('P0', 'drift', h, chords, new Array(len).fill(Math.max(2, base)));
      break;
    }
    case 'pedalPoint': {
      const pedalDeg = rng.chance(0.7) ? 0 : 4;
      const pedalPc = mod(h.scale.degreeToMidi(pedalDeg), 12);
      const len = rng.int(2, 4);
      const chords: Chord[] = [];
      const degs = markovLoop(h, rng, len, 0, colour);
      for (const d of degs) {
        let c = h.pickChord(d, rng);
        // Over the pedal: avoid a semitone above any chord tone, and tritones against the root.
        for (let tries = 0; c && tries < 6; tries++) {
          const clash = c.tones.some((t) => mod(pedalPc - t.pc, 12) === 1 || mod(t.pc - pedalPc, 12) === 1) || mod(pedalPc - c.rootPc, 12) === 6;
          if (!clash) break;
          c = h.pickChord(rng.pick([0, ...colour]), rng);
        }
        c = c ?? h.chord(0, 'triad')!;
        chords.push(withBass(c, pedalPc, sharps));
      }
      primary = makeProgression('P0', 'pedalPoint', h, chords, rhythmPattern(len, base, rng));
      break;
    }
  }
  out.push(primary);

  // Contrast: modal excursion away from the tonic, or reharmonisation of P0.
  const c = streams.get('harmony', 'contrast');
  let contrast: Progression;
  if (primary.chords.length <= 2 || c.chance(0.4)) {
    const start = c.pick(colour.length ? colour : [3, 5]);
    const len = c.weighted([[1, 0.6], [2, 2.5], [3, 1.5], [4, 1]] as const);
    const degs = len === 1 ? [start] : markovLoop(h, c, len, start, colour, 1, false);
    const chords = degs.map((d) => h.pickChord(d, c) ?? h.chord(d, 'triad')!);
    contrast = makeProgression('P1', 'contrast', h, chords, rhythmPattern(len, Math.max(1, base), c));
  } else {
    const chords = primary.chords.map((s, i) => {
      if (i > 0 && c.chance(0.55)) {
        const sub = mod(s.chord.degree + (c.chance(0.5) ? 2 : -2), 7);
        if (h.usable(sub)) return h.pickChord(sub, c) ?? s.chord;
      }
      return h.recolour(s.chord, c.chance(0.5) ? 1 : 0, c);
    });
    // Ensure it differs from the primary in at least one root.
    if (chords.every((ch, i) => ch.degree === primary.chords[i].chord.degree)) {
      const i = chords.length - 1;
      const sub = colour.find((d) => d !== chords[i].degree) ?? 3;
      chords[i] = h.pickChord(sub, c) ?? chords[i];
    }
    contrast = makeProgression('P1', 'contrast', h, chords, primary.chords.map((s) => s.bars));
  }
  out.push(contrast);

  // Long pieces get a further development progression for later sections.
  if (dna.harmonic.complexity > 0.35 || rng.chance(0.5)) {
    const d = streams.get('harmony', 'development');
    const start = d.pick([0, ...colour]);
    const len = d.int(3, 5);
    const degs = markovLoop(h, d, len, start, colour, 1.3, start === 0);
    const chords = degs.map((x) => h.pickChord(x, d, Math.min(1, h.complexity + 0.2)) ?? h.chord(x, 'triad')!);
    out.push(makeProgression('P2', 'drift', h, chords, rhythmPattern(len, Math.max(1, base), d)));
  }

  // Resolution (endings): approach chord → tonic.
  const r = streams.get('harmony', 'resolution');
  const approach = r.pick(colour.length ? colour : [3]);
  const res = h.pickChord(approach, r) ?? h.chord(approach, 'triad')!;
  const fin = h.pickChord(0, r, Math.max(0.3, h.complexity)) ?? h.chord(0, 'triad')!;
  out.push(makeProgression('PR', 'resolution', h, [res, fin], [Math.min(2, Math.max(1, base)), Math.max(2, Math.min(8, base * 2))]));
  return out;
}

/** The chord sounding at a bar offset within a progression (looping). */
export function chordAt(p: Progression, barInProgression: number): { slot: ChordSlot; index: number; barInChord: number } {
  let b = mod(barInProgression, p.totalBars);
  for (let i = 0; i < p.chords.length; i++) {
    if (b < p.chords[i].bars) return { slot: p.chords[i], index: i, barInChord: b };
    b -= p.chords[i].bars;
  }
  return { slot: p.chords[p.chords.length - 1], index: p.chords.length - 1, barInChord: 0 };
}
