/**
 * Curated scale library and scale-degree arithmetic.
 *
 * Melodic material is expressed in *scale degrees* (integers, unbounded, 0 = tonic
 * in the reference octave). Degree arithmetic makes diatonic transposition,
 * inversion and contour operations closed over the scale: a transformed motif can
 * never leave the selected pitch collection.
 */
import { mod } from './pitch.ts';

export type ScaleId =
  | 'ionian' | 'aeolian' | 'dorian' | 'mixolydian' | 'lydian' | 'majorPentatonic' | 'minorPentatonic';

export const SCALE_IDS: ScaleId[] = [
  'ionian', 'aeolian', 'dorian', 'mixolydian', 'lydian', 'majorPentatonic', 'minorPentatonic',
];

export interface ScaleDef {
  id: ScaleId;
  name: string;
  intervals: readonly number[];
  /** Heptatonic parents that may supply harmonic vocabulary (pentatonics only). */
  parents?: readonly ScaleId[];
  /** Third quality of the tonic. */
  tonicQuality: 'major' | 'minor';
  /** Rough perceived brightness, darkest 0 → brightest 1 (used by automatic selection). */
  brightness: number;
}

export const SCALES: Record<ScaleId, ScaleDef> = {
  ionian: { id: 'ionian', name: 'Major (Ionian)', intervals: [0, 2, 4, 5, 7, 9, 11], tonicQuality: 'major', brightness: 0.8 },
  aeolian: { id: 'aeolian', name: 'Natural Minor (Aeolian)', intervals: [0, 2, 3, 5, 7, 8, 10], tonicQuality: 'minor', brightness: 0.25 },
  dorian: { id: 'dorian', name: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10], tonicQuality: 'minor', brightness: 0.45 },
  mixolydian: { id: 'mixolydian', name: 'Mixolydian', intervals: [0, 2, 4, 5, 7, 9, 10], tonicQuality: 'major', brightness: 0.65 },
  lydian: { id: 'lydian', name: 'Lydian', intervals: [0, 2, 4, 6, 7, 9, 11], tonicQuality: 'major', brightness: 0.95 },
  majorPentatonic: {
    id: 'majorPentatonic', name: 'Major Pentatonic', intervals: [0, 2, 4, 7, 9],
    parents: ['ionian', 'mixolydian', 'lydian'], tonicQuality: 'major', brightness: 0.75,
  },
  minorPentatonic: {
    id: 'minorPentatonic', name: 'Minor Pentatonic', intervals: [0, 3, 5, 7, 10],
    parents: ['dorian', 'aeolian'], tonicQuality: 'minor', brightness: 0.35,
  },
};

export class Scale {
  readonly id: ScaleId;
  readonly root: number; // pitch class 0..11
  readonly intervals: readonly number[];
  readonly size: number;
  /** MIDI note of degree 0 (tonic in the C4..B4 octave). */
  readonly tonicMidi: number;
  private readonly pcSet: boolean[];

  constructor(root: number, id: ScaleId) {
    this.id = id;
    this.root = mod(root, 12);
    this.intervals = SCALES[id].intervals;
    this.size = this.intervals.length;
    this.tonicMidi = 60 + this.root;
    this.pcSet = new Array(12).fill(false);
    for (const iv of this.intervals) this.pcSet[mod(this.root + iv, 12)] = true;
  }

  get def(): ScaleDef { return SCALES[this.id]; }

  pitchClasses(): number[] { return this.intervals.map((iv) => mod(this.root + iv, 12)); }

  containsPc(pc: number): boolean { return this.pcSet[mod(pc, 12)]; }
  contains(midi: number): boolean { return this.pcSet[mod(midi, 12)]; }

  /** Degree (any integer) → MIDI note. */
  degreeToMidi(degree: number): number {
    const oct = Math.floor(degree / this.size);
    const idx = degree - oct * this.size;
    return this.tonicMidi + 12 * oct + this.intervals[idx];
  }

  /** Exact degree of an in-scale MIDI note, or null if the note is not in the scale. */
  midiToDegree(midi: number): number | null {
    const rel = midi - this.tonicMidi;
    const oct = Math.floor(rel / 12);
    const within = rel - oct * 12;
    const idx = this.intervals.indexOf(within);
    return idx < 0 ? null : oct * this.size + idx;
  }

  /** Nearest scale degree to an arbitrary MIDI note (ties resolve downward). */
  nearestDegree(midi: number): number {
    for (let d = 0; d <= 2; d++) {
      const lo = this.midiToDegree(midi - d);
      if (lo !== null) return lo;
      const hi = this.midiToDegree(midi + d);
      if (hi !== null) return hi;
    }
    return 0;
  }

  /** Lowest degree whose MIDI note is >= midi. */
  degreeAtOrAbove(midi: number): number {
    let d = this.nearestDegree(midi);
    while (this.degreeToMidi(d) < midi) d++;
    while (this.degreeToMidi(d - 1) >= midi) d--;
    return d;
  }

  /** Index of a pitch class within the scale (0..size-1) or -1. */
  pcIndex(pc: number): number {
    return this.intervals.indexOf(mod(pc - this.root, 12));
  }
}

/** The heptatonic scale that supplies chords for a given melodic scale. */
export function harmonicParent(id: ScaleId, choice: number): ScaleId {
  const parents = SCALES[id].parents;
  if (!parents) return id;
  return parents[Math.min(parents.length - 1, Math.max(0, choice))];
}
