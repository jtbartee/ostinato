/** Pitch fundamentals: pitch classes, naming, MIDI ↔ frequency. */
import { A4_HZ } from '../version.ts';

export const PITCH_CLASS_NAMES_SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const PITCH_CLASS_NAMES_FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

/** UI labels for the twelve roots, with enharmonic pairs spelled out. */
export const ROOT_LABELS = ['C', 'C♯ / D♭', 'D', 'E♭ / D♯', 'E', 'F', 'F♯ / G♭', 'G', 'A♭ / G♯', 'A', 'B♭ / A♯', 'B'];

/** Conventional key spelling: sharps for G D A E B F♯ (and their relatives), flats otherwise. */
export function preferSharps(rootPc: number, isMinorish: boolean): boolean {
  const majorTonic = isMinorish ? mod(rootPc + 3, 12) : rootPc;
  return [7, 2, 9, 4, 11, 6].includes(majorTonic);
}

export function pcName(pc: number, sharps: boolean): string {
  return (sharps ? PITCH_CLASS_NAMES_SHARP : PITCH_CLASS_NAMES_FLAT)[mod(pc, 12)];
}

export function midiName(midi: number, sharps = false): string {
  return `${pcName(midi, sharps)}${Math.floor(midi / 12) - 1}`;
}

export function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** 12-TET: f = A4 · 2^((n − 69)/12). */
export function midiToFreq(midi: number, a4 = A4_HZ): number {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq: number, a4 = A4_HZ): number {
  return 69 + 12 * Math.log2(freq / a4);
}

export function centsBetween(f1: number, f2: number): number {
  return 1200 * Math.log2(f2 / f1);
}

/** 2^(k/12) for k = 0..11, as literals, so composition-side maths never depends on Math.pow. */
const SEMITONE_RATIOS = [
  1, 1.0594630943592953, 1.122462048309373, 1.189207115002721, 1.2599210498948732, 1.3348398541700344,
  1.4142135623730951, 1.4983070768766815, 1.5874010519681994, 1.6817928305074290, 1.7817974362806785, 1.8877486253633868,
];

/**
 * Deterministic 12-TET frequency for integer MIDI notes: only multiplications by
 * literals and exact powers of two, so results are bit-identical in every JS engine.
 */
export function midiToFreqExact(midi: number, a4 = A4_HZ): number {
  const n = Math.round(midi) - 69;
  const oct = Math.floor(n / 12);
  let f = a4 * SEMITONE_RATIOS[n - oct * 12];
  if (oct > 0) for (let i = 0; i < oct; i++) f *= 2;
  else for (let i = 0; i < -oct; i++) f *= 0.5;
  return f;
}
