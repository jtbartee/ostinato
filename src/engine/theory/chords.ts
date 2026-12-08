/**
 * Diatonic chord construction with avoid-note rules.
 *
 * Chords are built by stacking diatonic thirds (or fourths) from a scale degree,
 * so every chord tone belongs to the harmonic scale. Extensions are admitted only
 * when they obey common jazz/modal "avoid note" practice:
 *  - no ♭9 (an extension a semitone above the root),
 *  - no natural 11 over a major third (it forms a ♭9 against the third),
 *  - no ♯11, no ♭13,
 *  - no diminished or augmented fifths (diminished triads are excluded outright).
 * Pentatonic scales take harmonic vocabulary from a heptatonic parent (see scales.ts).
 */
import { Scale } from './scales.ts';
import { mod, pcName } from './pitch.ts';

export type ChordKind =
  | 'triad' | 'seventh' | 'ninth' | 'add9' | 'six' | 'sixNine' | 'sus2' | 'sus4'
  | 'nineSus4' | 'eleventh' | 'fifth' | 'quartal';

export const CHORD_KINDS: ChordKind[] = [
  'triad', 'seventh', 'ninth', 'add9', 'six', 'sixNine', 'sus2', 'sus4', 'nineSus4', 'eleventh', 'fifth', 'quartal',
];

export type ToneRole =
  | 'root' | 'third' | 'fifth' | 'seventh' | 'ninth' | 'eleventh' | 'sixth' | 'sus2' | 'sus4' | 'q2' | 'q3';

export interface ChordTone {
  role: ToneRole;
  pc: number;
  /** Semitones above the chord root, as stacked (0..23). */
  iv: number;
  /** Tones that define the chord's colour and should survive voicing reduction. */
  essential: boolean;
}

export type ChordQuality = 'major' | 'minor' | 'dominant' | 'sus' | 'power' | 'quartal';

export interface Chord {
  /** Scale degree (0..6) of the root within the harmonic scale. */
  degree: number;
  rootPc: number;
  kind: ChordKind;
  quality: ChordQuality;
  tones: ChordTone[];
  /** Pitch class for the bass (root unless an inversion / pedal is requested). */
  bassPc: number;
  /** Heuristic tension 0..~3 (tritones, major sevenths, extension count). */
  tension: number;
  symbol: string;
}

/** Semitone interval from degree to degree+steps within the scale. */
function stackIv(scale: Scale, degree: number, steps: number): number {
  return scale.degreeToMidi(degree + steps) - scale.degreeToMidi(degree);
}

export function buildChord(scale: Scale, degree: number, kind: ChordKind, sharps = false): Chord | null {
  const d = mod(degree, scale.size);
  const rootPc = mod(scale.degreeToMidi(d), 12);
  const third = stackIv(scale, d, 2);
  const fifth = stackIv(scale, d, 4);
  const seventh = stackIv(scale, d, 6);
  const ninth = stackIv(scale, d, 8);
  const eleventh = stackIv(scale, d, 10);
  const sixth = stackIv(scale, d, 5);
  const second = stackIv(scale, d, 1);
  const fourth = stackIv(scale, d, 3);
  const tones: ChordTone[] = [{ role: 'root', pc: rootPc, iv: 0, essential: true }];
  const add = (role: ToneRole, iv: number, essential: boolean) =>
    tones.push({ role, pc: mod(rootPc + iv, 12), iv, essential });

  if (kind !== 'quartal' && fifth !== 7) return null; // no diminished/augmented triads
  const minor = third === 3;
  let quality: ChordQuality = minor ? 'minor' : 'major';

  switch (kind) {
    case 'triad':
      add('third', third, true); add('fifth', 7, false); break;
    case 'seventh':
      add('third', third, true); add('fifth', 7, false); add('seventh', seventh, true);
      if (!minor && seventh === 10) quality = 'dominant';
      break;
    case 'ninth':
      if (ninth !== 14) return null;
      add('third', third, true); add('fifth', 7, false); add('seventh', seventh, true); add('ninth', 14, true);
      if (!minor && seventh === 10) quality = 'dominant';
      break;
    case 'add9':
      if (ninth !== 14) return null;
      add('third', third, true); add('fifth', 7, false); add('ninth', 14, true); break;
    case 'six':
      if (sixth !== 9) return null;
      add('third', third, true); add('fifth', 7, false); add('sixth', 9, true); break;
    case 'sixNine':
      if (sixth !== 9 || ninth !== 14) return null;
      add('third', third, true); add('fifth', 7, false); add('sixth', 9, true); add('ninth', 14, true); break;
    case 'sus2':
      if (second !== 2) return null;
      add('sus2', 2, true); add('fifth', 7, true); quality = 'sus'; break;
    case 'sus4':
      if (fourth !== 5) return null;
      add('sus4', 5, true); add('fifth', 7, true); quality = 'sus'; break;
    case 'nineSus4':
      if (fourth !== 5 || seventh !== 10 || ninth !== 14) return null;
      add('sus4', 5, true); add('fifth', 7, false); add('seventh', 10, true); add('ninth', 14, true);
      quality = 'sus'; break;
    case 'eleventh':
      // m11 only: natural 11 over a major third is an avoid note.
      if (!minor || seventh !== 10 || eleventh !== 17) return null;
      add('third', 3, true); add('fifth', 7, false); add('seventh', 10, true);
      if (ninth === 14) add('ninth', 14, false);
      add('eleventh', 17, true);
      break;
    case 'fifth':
      add('fifth', 7, true); quality = 'power'; break;
    case 'quartal': {
      // Stacked perfect fourths within the scale: root, +5, +10 (, +15).
      const q1 = stackIv(scale, d, 3);
      const q2 = stackIv(scale, d + 3, 3);
      const q3 = stackIv(scale, d + 6, 3);
      if (q1 !== 5 || q2 !== 5) return null;
      add('sus4', 5, true); add('q2', 10, true);
      if (q3 === 5) add('q3', 15, false);
      quality = 'quartal';
      break;
    }
  }

  const chord: Chord = {
    degree: d, rootPc, kind, quality, tones, bassPc: rootPc,
    tension: chordTension(tones), symbol: '',
  };
  if (!avoidNoteSafe(chord)) return null;
  chord.symbol = chordSymbol(chord, sharps);
  return chord;
}

/** Reject ♭9 relationships between any extension and the root or third. */
function avoidNoteSafe(c: Chord): boolean {
  const ext = c.tones.filter((t) => t.iv > 7 || t.role === 'eleventh' || t.role === 'sixth' || t.role === 'ninth');
  for (const e of ext) {
    if (mod(e.pc - c.rootPc, 12) === 1) return false; // ♭9 over root
    for (const t of c.tones) {
      if (t === e || t.role === 'root') continue;
      if (t.role === 'third' && mod(e.pc - t.pc, 12) === 1) return false; // 11 over major 3rd etc.
    }
  }
  return true;
}

export function chordTension(tones: ChordTone[]): number {
  let t = 0;
  for (let i = 0; i < tones.length; i++) {
    for (let j = i + 1; j < tones.length; j++) {
      const iv = mod(tones[j].pc - tones[i].pc, 12);
      if (iv === 6) t += 1;
      else if (iv === 1 || iv === 11) t += 0.5;
    }
  }
  t += Math.max(0, tones.length - 3) * 0.15;
  return t;
}

export function chordSymbol(c: Chord, sharps: boolean): string {
  const r = pcName(c.rootPc, sharps);
  const has = (role: ToneRole) => c.tones.some((t) => t.role === role);
  const seventh = c.tones.find((t) => t.role === 'seventh');
  const maj7 = seventh?.iv === 11;
  const m = c.quality === 'minor' ? 'm' : '';
  let s: string;
  switch (c.kind) {
    case 'triad': s = m; break;
    case 'seventh': s = c.quality === 'minor' ? 'm7' : maj7 ? 'maj7' : '7'; break;
    case 'ninth': s = c.quality === 'minor' ? 'm9' : maj7 ? 'maj9' : '9'; break;
    case 'add9': s = `${m}add9`; break;
    case 'six': s = `${m}6`; break;
    case 'sixNine': s = `${m}6/9`; break;
    case 'sus2': s = 'sus2'; break;
    case 'sus4': s = 'sus4'; break;
    case 'nineSus4': s = '9sus4'; break;
    case 'eleventh': s = has('ninth') ? 'm11' : 'm7(11)'; break;
    case 'fifth': s = '5'; break;
    case 'quartal': s = 'sus4(♭7)'; break;
  }
  const bass = c.bassPc !== c.rootPc ? `/${pcName(c.bassPc, sharps)}` : '';
  return `${r}${s}${bass}`;
}

/** Copy of a chord with a different bass pitch class (inversion or pedal). */
export function withBass(c: Chord, bassPc: number, sharps = false): Chord {
  const out: Chord = { ...c, tones: c.tones.map((t) => ({ ...t })), bassPc: mod(bassPc, 12) };
  out.symbol = chordSymbol(out, sharps);
  return out;
}

/** Roman numeral label (functional analysis aid for the composition data). */
export function romanNumeral(scale: Scale, c: Chord): string {
  const numerals = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  const iv = mod(c.rootPc - scale.root, 12);
  const majorRef = [0, 2, 4, 5, 7, 9, 11];
  const base = numerals[c.degree] ?? '?';
  const flat = majorRef[c.degree] !== undefined && iv < majorRef[c.degree] ? '♭' : '';
  const sharp = majorRef[c.degree] !== undefined && iv > majorRef[c.degree] ? '♯' : '';
  const label = c.quality === 'minor' ? base.toLowerCase() : base;
  return `${flat}${sharp}${label}`;
}

/** All valid chords of each kind on each degree of a heptatonic harmonic scale. */
export function diatonicInventory(scale: Scale): Map<number, Chord[]> {
  const out = new Map<number, Chord[]>();
  for (let d = 0; d < scale.size; d++) {
    const list: Chord[] = [];
    for (const k of CHORD_KINDS) {
      const c = buildChord(scale, d, k);
      if (c) list.push(c);
    }
    out.set(d, list);
  }
  return out;
}

/** Pitch classes of a chord. */
export function chordPcs(c: Chord): number[] {
  return c.tones.map((t) => t.pc);
}

/** Classify the role of a pitch class against a chord (for melodic fitting). */
export type PcRelation = 'chord' | 'tension' | 'avoid' | 'foreign';

export function relationToChord(pc: number, c: Chord): PcRelation {
  const p = mod(pc, 12);
  if (c.tones.some((t) => t.pc === p)) return 'chord';
  // ♭9 against any chord tone (semitone above) is an avoid note on strong beats.
  if (c.tones.some((t) => mod(p - t.pc, 12) === 1)) return 'avoid';
  const iv = mod(p - c.rootPc, 12);
  // Available tensions: 9, 11 (minor/sus), 13/6, major 7 over major triads.
  if (iv === 2 || iv === 9) return 'tension';
  if (iv === 5 && c.quality !== 'major' && c.quality !== 'dominant') return 'tension';
  if (iv === 11 && c.quality === 'major') return 'tension';
  if (iv === 10 && c.quality !== 'major') return 'tension';
  return 'foreign';
}
