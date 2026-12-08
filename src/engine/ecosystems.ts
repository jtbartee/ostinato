/**
 * Sonic ecosystems: coherent production aesthetics expressed as *biases*.
 *
 * An ecosystem never dictates an arrangement or melody. It shifts the weights of
 * downstream decisions (groove family, tempo region, instrument families, space,
 * production colour…). A composition blends a primary ecosystem with up to two
 * secondary ones; weights are mixed, not presets stacked.
 */
import type { EcosystemId, GrooveFamily, HarmonicStrategy, MotifKind, TransitionKind, EndingStrategy } from './types.ts';
import type { ScaleId } from './theory/scales.ts';

export type Weights<K extends string> = Partial<Record<K, number>>;

export interface EcosystemProfile {
  id: EcosystemId;
  name: string;
  blurb: string;
  tempo: [number, number];
  grooves: Weights<GrooveFamily>;
  meters: Weights<string>;
  scales: Weights<ScaleId>;
  harmonic: Weights<HarmonicStrategy>;
  motifKinds: Weights<MotifKind>;
  families: {
    harmony: Weights<string>; melodic: Weights<string>; bass: Weights<string>;
    perc: Weights<string>; texture: Weights<string>;
  };
  mood: { valence: number; energy: number; warmth: number; brightness: number; psychedelia: number; dust: number; space: number };
  production: { tape: number; saturation: number; noise: number; detune: number; air: number; delayFeedback: number };
  atmosphere: number;
  complexity: number;
  density: number;
  transitions: Weights<TransitionKind>;
  endings: Weights<EndingStrategy>;
  compatible: EcosystemId[];
}

export const ECOSYSTEMS: Record<EcosystemId, EcosystemProfile> = {
  pastoral: {
    id: 'pastoral', name: 'Pastoral Psychedelia',
    blurb: 'Tape-coloured melodies, gentle detune, wooden percussion, nostalgic harmony.',
    tempo: [70, 102],
    grooves: { downtempo: 3, minimalPulse: 2, interlocking: 1.2, beatless: 1, broken: 0.6 },
    meters: { '4/4': 6, '3/4': 2, '6/8': 2, '5/4': 0.4 },
    scales: { ionian: 3, mixolydian: 3, lydian: 2, majorPentatonic: 3, dorian: 1.5, aeolian: 0.8 },
    harmonic: { oscillation: 2, cycle: 3, descent: 2, drift: 1.5, stasis: 0.7, pedalPoint: 1 },
    motifKinds: { phrase: 3, cell: 2, arpeggio: 1.5, callResponse: 1.5, textural: 0.6, syncopated: 0.8 },
    families: {
      harmony: { magneticChoir: 3, velvetKeys: 2.5, analogClouds: 2, resonantWood: 1, electricDreams: 1 },
      melodic: { breathFlute: 3, tapeLead: 2.5, roundPluck: 2, warmMallet: 1, resonantPluck: 1.5 },
      bass: { velvetBass: 2, electricRoot: 2.5, submarine: 1.5, undercurrent: 1 },
      perc: { woodStone: 3, dustKit: 2.5, brushwork: 2, foundObjects: 1 },
      texture: { magneticDust: 3, afterimage: 2, vapor: 1.2, haze: 1, residue: 1 },
    },
    mood: { valence: 0.7, energy: 0.4, warmth: 0.8, brightness: 0.5, psychedelia: 0.55, dust: 0.7, space: 0.5 },
    production: { tape: 0.75, saturation: 0.35, noise: 0.5, detune: 0.6, air: 0.45, delayFeedback: 0.35 },
    atmosphere: 0.45, complexity: 0.55, density: 0.45,
    transitions: { seamless: 3, filterBlend: 2, breath: 1, fill: 1, swell: 1, dropout: 0.7 },
    endings: { harmonicResolution: 2, sustainedChord: 1.5, decayingPhrase: 2, motifReturn: 2, preparedFade: 1, dissolution: 1 },
    compatible: ['microsound', 'weightless', 'liquid', 'dub'],
  },
  dub: {
    id: 'dub', name: 'Submerged Dub',
    blurb: 'Deep controlled bass, sparse percussion, filtered fragments, rhythmic echo, negative space.',
    tempo: [62, 82],
    grooves: { dub: 6, broken: 1, minimalPulse: 1.2, beatless: 0.5 },
    meters: { '4/4': 9, '6/8': 0.5 },
    scales: { aeolian: 3, dorian: 4, minorPentatonic: 3, mixolydian: 1 },
    harmonic: { stasis: 3, oscillation: 3, pedalPoint: 2, cycle: 1, drift: 0.5 },
    motifKinds: { cell: 3, syncopated: 3, bassFigure: 2.5, chordGesture: 2, phrase: 1 },
    families: {
      harmony: { electricDreams: 2.5, solarOrgan: 2, analogClouds: 1.5, velvetKeys: 1 },
      melodic: { roundPluck: 2, fmMelody: 1.5, softLead: 1, resonantPluck: 1.5, voxFormant: 0.8 },
      bass: { dubVessel: 4, submarine: 3, undercurrent: 1 },
      perc: { dubKit: 5, microclick: 1.2, softCircuit: 1, brushwork: 0.6 },
      texture: { afterimage: 2.5, haze: 2, residue: 2, magneticDust: 1.2, vapor: 1 },
    },
    mood: { valence: 0.35, energy: 0.4, warmth: 0.75, brightness: 0.3, psychedelia: 0.7, dust: 0.45, space: 0.85 },
    production: { tape: 0.45, saturation: 0.35, noise: 0.35, detune: 0.3, air: 0.35, delayFeedback: 0.62 },
    atmosphere: 0.55, complexity: 0.35, density: 0.3,
    transitions: { echoThrow: 4, dropout: 3, breath: 1.5, seamless: 1.5, filterBlend: 1.5 },
    endings: { dissolution: 2, rhythmicReduction: 2, atmospheric: 2, finalAccent: 1, openEnded: 1, preparedFade: 1 },
    compatible: ['weightless', 'microsound', 'liquid', 'pastoral'],
  },
  motorik: {
    id: 'motorik', name: 'Cosmic Motorik',
    blurb: 'Repeating analog bass sequences, hypnotic propulsion, understated drums, slow harmonic evolution.',
    tempo: [104, 128],
    grooves: { motorik: 6, minimalPulse: 2, interlocking: 1 },
    meters: { '4/4': 10 },
    scales: { dorian: 3, mixolydian: 3, aeolian: 2, ionian: 1, lydian: 1.2, minorPentatonic: 0.8 },
    harmonic: { stasis: 2, oscillation: 3, pedalPoint: 2.5, cycle: 1.5, drift: 1 },
    motifKinds: { arpeggio: 3, bassFigure: 3, cell: 2, phrase: 1.2, chordGesture: 1 },
    families: {
      harmony: { solarOrgan: 3, analogClouds: 3, magneticChoir: 1, glassBloom: 0.8 },
      melodic: { subduedArp: 4, softLead: 2, tapeLead: 1, fmMelody: 1 },
      bass: { motorikBass: 5, velvetBass: 2, submarine: 1 },
      perc: { motorikKit: 4, softCircuit: 3, softMachinery: 2 },
      texture: { aether: 1.5, haze: 1.2, particles: 1, refraction: 1 },
    },
    mood: { valence: 0.55, energy: 0.7, warmth: 0.6, brightness: 0.55, psychedelia: 0.7, dust: 0.3, space: 0.55 },
    production: { tape: 0.4, saturation: 0.45, noise: 0.25, detune: 0.45, air: 0.5, delayFeedback: 0.4 },
    atmosphere: 0.35, complexity: 0.5, density: 0.65,
    transitions: { seamless: 4, filterBlend: 3, fill: 1.5, dropout: 1 },
    endings: { rhythmicReduction: 2.5, finalAccent: 1.5, dissolution: 1.5, preparedFade: 1.5, openEnded: 1, motifReturn: 1 },
    compatible: ['weightless', 'liquid', 'microsound'],
  },
  weightless: {
    id: 'weightless', name: 'Weightless Ambient',
    blurb: 'Expansive voicings, suspended harmony, airy textures, gentle pulses, wide space.',
    tempo: [52, 86],
    grooves: { beatless: 6, minimalPulse: 2, microsound: 1 },
    meters: { '4/4': 6, '3/4': 2, '6/8': 1.5 },
    scales: { lydian: 3, ionian: 2, majorPentatonic: 2, dorian: 2, aeolian: 1, mixolydian: 1 },
    harmonic: { drift: 3, stasis: 2, pedalPoint: 2, oscillation: 2, cycle: 1 },
    motifKinds: { textural: 3, cell: 2, phrase: 2, arpeggio: 1, callResponse: 0.8 },
    families: {
      harmony: { analogClouds: 3, glassBloom: 3, magneticChoir: 2, solarOrgan: 1 },
      melodic: { warmMallet: 1.5, breathFlute: 1.5, fmMelody: 1.5, voxFormant: 1, resonantPluck: 1 },
      bass: { undercurrent: 4, submarine: 2 },
      perc: { microclick: 1, brushwork: 1, woodStone: 0.5 },
      texture: { aether: 3, vapor: 3, haze: 2, particles: 1.2, driftwood: 1 },
    },
    mood: { valence: 0.6, energy: 0.2, warmth: 0.6, brightness: 0.6, psychedelia: 0.55, dust: 0.3, space: 0.95 },
    production: { tape: 0.3, saturation: 0.15, noise: 0.2, detune: 0.45, air: 0.7, delayFeedback: 0.45 },
    atmosphere: 0.8, complexity: 0.6, density: 0.2,
    transitions: { seamless: 3, swell: 3, filterBlend: 2, breath: 1 },
    endings: { sustainedChord: 2.5, atmospheric: 3, texturalDisappearance: 2, harmonicResolution: 1.5, openEnded: 1 },
    compatible: ['pastoral', 'dub', 'motorik', 'liquid', 'microsound'],
  },
  liquid: {
    id: 'liquid', name: 'Liquid Electronics',
    blurb: 'Woozy melodies, soft saturation, elastic bass, unstable analog timbre, psychedelic stereo.',
    tempo: [80, 102],
    grooves: { downtempo: 3, broken: 3, minimalPulse: 1.2, interlocking: 0.8 },
    meters: { '4/4': 8, '6/8': 1, '3/4': 0.6 },
    scales: { dorian: 3, mixolydian: 2, aeolian: 2, lydian: 1.2, minorPentatonic: 2, ionian: 0.8 },
    harmonic: { cycle: 3, oscillation: 2, descent: 2, drift: 1.5, pedalPoint: 1 },
    motifKinds: { phrase: 3, syncopated: 2.5, callResponse: 2, cell: 1.2, chordGesture: 1.2 },
    families: {
      harmony: { electricDreams: 3, velvetKeys: 2, analogClouds: 2, solarOrgan: 1 },
      melodic: { liquidLead: 4, fmMelody: 2, voxFormant: 2, softLead: 1.5 },
      bass: { velvetBass: 3, electricRoot: 2, submarine: 2 },
      perc: { softCircuit: 3, dustKit: 2, softMachinery: 1 },
      texture: { refraction: 2, afterimage: 1.5, vapor: 1.2, haze: 1 },
    },
    mood: { valence: 0.5, energy: 0.5, warmth: 0.7, brightness: 0.5, psychedelia: 0.85, dust: 0.4, space: 0.6 },
    production: { tape: 0.55, saturation: 0.5, noise: 0.3, detune: 0.75, air: 0.45, delayFeedback: 0.45 },
    atmosphere: 0.45, complexity: 0.65, density: 0.5,
    transitions: { seamless: 2, filterBlend: 2.5, echoThrow: 1.5, swell: 1.5, fill: 1 },
    endings: { decayingPhrase: 2, motifReturn: 2, openEnded: 1.5, dissolution: 1.5, harmonicResolution: 1 },
    compatible: ['dub', 'pastoral', 'motorik', 'weightless'],
  },
  microsound: {
    id: 'microsound', name: 'Organic Microsound',
    blurb: 'Tiny melodic fragments, interlocking rhythms, mallets, delicate clicks, tactile textures.',
    tempo: [90, 120],
    grooves: { microsound: 5, interlocking: 3, minimalPulse: 1.2, broken: 0.6 },
    meters: { '4/4': 6, '3/4': 1.2, '5/4': 1, '7/8': 0.8, '6/8': 1 },
    scales: { majorPentatonic: 2, minorPentatonic: 2, dorian: 2, ionian: 1, aeolian: 1, lydian: 1.2 },
    harmonic: { stasis: 2, oscillation: 2, cycle: 2, pedalPoint: 1.5, drift: 1 },
    motifKinds: { cell: 3, arpeggio: 2.5, syncopated: 2, textural: 1.5, phrase: 1 },
    families: {
      harmony: { resonantWood: 3, velvetKeys: 2, glassBloom: 2, electricDreams: 1 },
      melodic: { warmMallet: 4, roundPluck: 2, resonantPluck: 2, fmMelody: 1 },
      bass: { submarine: 2, electricRoot: 1.5, undercurrent: 1, velvetBass: 1 },
      perc: { microclick: 4, woodStone: 3, foundObjects: 2.5, softMachinery: 1 },
      texture: { particles: 4, residue: 2, magneticDust: 2, driftwood: 2 },
    },
    mood: { valence: 0.55, energy: 0.5, warmth: 0.55, brightness: 0.6, psychedelia: 0.45, dust: 0.55, space: 0.45 },
    production: { tape: 0.35, saturation: 0.2, noise: 0.45, detune: 0.3, air: 0.6, delayFeedback: 0.35 },
    atmosphere: 0.4, complexity: 0.6, density: 0.6,
    transitions: { seamless: 3, breath: 2, dropout: 1.5, fill: 1.5 },
    endings: { rhythmicReduction: 2, texturalDisappearance: 2, decayingPhrase: 2, finalAccent: 1.2, motifReturn: 1 },
    compatible: ['pastoral', 'dub', 'weightless', 'motorik'],
  },
};

export const ECOSYSTEM_IDS = Object.keys(ECOSYSTEMS) as EcosystemId[];

/** Groove-family tempo regions (BPM, quarter note). */
export const GROOVE_TEMPO: Record<GrooveFamily, [number, number]> = {
  motorik: [100, 128],
  dub: [62, 80],
  downtempo: [74, 98],
  microsound: [90, 122],
  broken: [80, 100],
  minimalPulse: [82, 118],
  beatless: [52, 84],
  interlocking: [92, 116],
};

/** Mix two weight tables by blend coefficients. */
export function blendWeights<K extends string>(tables: Array<[Weights<K>, number]>): Weights<K> {
  const out: Weights<K> = {};
  for (const [t, w] of tables) {
    for (const k of Object.keys(t) as K[]) {
      out[k] = (out[k] ?? 0) + (t[k] ?? 0) * w;
    }
  }
  return out;
}
