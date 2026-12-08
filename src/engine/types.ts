/**
 * Canonical composition representation.
 *
 * Everything the renderer needs is in `Composition`: it is plain JSON, fully
 * deterministic for a given (seed, settings, ENGINE_VERSION), and independent of
 * the UI/visualisation. Musical time is expressed in ticks (PPQ = 960); conversion
 * to samples happens only in the renderer.
 */
import type { ScaleId } from './theory/scales.ts';
import type { Chord } from './theory/chords.ts';

export type EcosystemId = 'pastoral' | 'dub' | 'motorik' | 'weightless' | 'liquid' | 'microsound';
export type Character = EcosystemId | 'unrestricted';

export interface Settings {
  /** Root pitch class 0..11 (C = 0). */
  root: number;
  scale: ScaleId | 'auto';
  durationSec: number;
  character: Character;
  seed: string;
}

export type GrooveFamily =
  | 'motorik' | 'dub' | 'downtempo' | 'microsound' | 'broken' | 'minimalPulse' | 'beatless' | 'interlocking';

export interface Meter {
  label: string;
  stepsPerBar: number;
  /** Beat grouping in sixteenth steps, e.g. [4,4,4,4] or [6,6] or [4,4,6]. */
  groups: number[];
}

export type HarmonicStrategy = 'stasis' | 'oscillation' | 'cycle' | 'descent' | 'drift' | 'pedalPoint';
export type MotifKind =
  | 'cell' | 'phrase' | 'arpeggio' | 'syncopated' | 'bassFigure' | 'chordGesture' | 'textural' | 'callResponse';
export type EndingStrategy =
  | 'dissolution' | 'rhythmicReduction' | 'motifReturn' | 'harmonicResolution' | 'sustainedChord'
  | 'texturalDisappearance' | 'finalAccent' | 'atmospheric' | 'decayingPhrase' | 'openEnded' | 'preparedFade';
export type TransitionKind = 'seamless' | 'dropout' | 'fill' | 'echoThrow' | 'filterBlend' | 'swell' | 'breath';
export type OpeningBehavior = 'emergence' | 'immediate' | 'dense' | 'sparseMotif' | 'rhythmFirst' | 'droneFirst' | 'bassFirst';
export type JourneyShape = 'arc' | 'multiPeak' | 'plateau' | 'descent' | 'ascent' | 'wave' | 'terraced' | 'alternating' | 'through';

export interface MusicalDNA {
  ecosystems: Partial<Record<EcosystemId, number>>;
  primaryEcosystem: EcosystemId;
  mood: {
    valence: number; energy: number; warmth: number; brightness: number;
    psychedelia: number; dust: number; space: number;
  };
  emotionalCharacter: string;
  root: number;
  scale: ScaleId;
  harmonicScale: ScaleId;
  scaleAuto: boolean;
  tempo: number;
  meter: Meter;
  swing: number;
  grooveFamily: GrooveFamily;
  rhythmicDensity: number;
  harmonic: {
    strategy: HarmonicStrategy;
    complexity: number;
    barsPerChord: number;
    cadential: number;
  };
  motif: { kind: MotifKind; cycleSteps: number; persistence: number; register: 'low' | 'mid' | 'high' };
  registerSpread: number;
  atmosphericDensity: number;
  spatialDepth: number;
  psychedelicModulation: number;
  dynamicRange: number;
  arrangementComplexity: number;
  repetition: { familiarity: number; variation: number; surprise: number; strategy: string };
  variationStrategy: string[];
  transitionWeights: Partial<Record<TransitionKind, number>>;
  production: { tape: number; saturation: number; noise: number; detune: number; air: number; delayFeedback: number };
  opening: OpeningBehavior;
  journey: JourneyShape[];
  ending: EndingStrategy;
}

export type Role =
  | 'motif' | 'counter' | 'response' | 'harmony' | 'chordGesture' | 'bass' | 'rhythmAnchor' | 'rhythmSecondary'
  | 'texture' | 'atmosphere' | 'accent';

export type StemGroup = 'bass' | 'percussion' | 'motif' | 'melodic' | 'harmony' | 'texture';

export type Algo =
  | 'subtractive' | 'fm' | 'additive' | 'modal' | 'karplus' | 'breath' | 'formant' | 'drum' | 'grain' | 'noiseBed';

export type DrumPieceType = 'kick' | 'snare' | 'rim' | 'hat' | 'shaker' | 'click' | 'tom' | 'wood' | 'brush' | 'object' | 'tick';

export interface DrumPiece {
  type: DrumPieceType;
  /** Free synthesis parameters for this piece (pitch, decay, tone, noise…). */
  params: Record<string, number>;
  pan: number;
  gain: number;
}

export interface InstrumentSpec {
  id: string;
  index: number;
  family: string;
  label: string;
  algo: Algo;
  role: Role;
  group: StemGroup;
  register: [number, number];
  poly: number;
  patch: Record<string, number>;
  kit?: DrumPiece[];
  pan: number;
  width: number;
  /** 0 = intimate/near … 1 = distant. Shapes reverb sends and pre-send damping. */
  distance: number;
  sends: { delay: number; near: number; far: number };
  inserts: { chorus: number; phaser: number; tape: number; autopan: number; drive: number };
  eq: { hpf: number; lpf: number; lowShelfDb: number; presenceDb: number; airDb: number };
  humanize: { feelMs: number; jitterMs: number; velJitter: number };
  /** Role-based loudness offset relative to the primary motif (LU). */
  mixOffset: number;
  /** Calibrated gain (dB) to reach the role's loudness target; set by calibration. */
  gainDb: number;
  priority: number;
  /** Instrument whose material this one derives from (textures), if any. */
  derivedFrom?: string;
}

export interface NoteEvent {
  inst: number;
  tick: number;
  dur: number;
  /** MIDI pitch, or drum piece index for kits. */
  pitch: number;
  vel: number;
  /** Microtiming offset in milliseconds (humanisation / groove feel). */
  offsetMs: number;
  /** Portamento from the previous note, ms (mono instruments). */
  glide?: number;
}

export type AutoParam = 'gain' | 'bright' | 'delay' | 'reverb' | 'width';

export interface AutomationLane {
  inst: number; // -1 = master
  param: AutoParam;
  /** [tick, value] breakpoints, linearly interpolated. gain in dB, others as multipliers. */
  points: [number, number][];
}

export interface ChordSlot { chord: Chord; bars: number; roman: string }

export interface Progression {
  id: string;
  strategy: HarmonicStrategy | 'contrast' | 'resolution';
  chords: ChordSlot[];
  totalBars: number;
}

export interface MotifNote {
  /** Onset within the motif cycle, in sixteenth steps. */
  step: number;
  /** Duration in steps (may be fractional for articulation). */
  dur: number;
  /** Scale degree (pitchMode 'scale'), chord-tone index ('chord') or bass-relative degree ('root'). */
  deg: number;
  vel: number;
}

export interface Motif {
  id: string;
  parent: string | null;
  kind: MotifKind;
  pitchMode: 'scale' | 'chord' | 'root';
  cycleSteps: number;
  notes: MotifNote[];
  lineage: string[];
  /** Similarity to the primary motif (0..1), for recognisability tracking. */
  similarity: number;
}

export type SectionKind =
  | 'opening' | 'establish' | 'development' | 'contrast' | 'atmospheric' | 'peak' | 'plateau' | 'return'
  | 'dissolve' | 'coda';

export interface TrajectoryValues {
  energy: number; rhythm: number; harmony: number; count: number; motif: number; atmosphere: number;
  width: number; depth: number; bright: number; tension: number; dynamics: number; variation: number;
}

export interface SectionInstrument {
  inst: number;
  /** Level offset in dB relative to the instrument's calibrated gain. */
  levelDb: number;
  /** Bars into the section at which it enters / leaves (enter < exit). */
  enterBar: number;
  exitBar: number;
  density: number;
  /** Motif variant played (motif-bearing roles). */
  motifId?: string;
}

export interface Section {
  index: number;
  label: string;
  material: string;
  kind: SectionKind;
  startBar: number;
  bars: number;
  progressionId: string;
  values: TrajectoryValues;
  instruments: SectionInstrument[];
  transitionIn: TransitionKind;
}

export interface EffectsSpec {
  delay: { beats: number; beatsR: number; feedback: number; lowCut: number; highCut: number; diffusion: number; modDepth: number; drive: number };
  near: { size: number; decay: number; damping: number; preDelayMs: number; width: number; mod: number };
  far: { size: number; decay: number; damping: number; preDelayMs: number; width: number; mod: number };
  returns: { delay: number; near: number; far: number };
}

export interface Composition {
  engineVersion: string;
  settings: Settings;
  seed: string;
  title: string;
  dna: MusicalDNA;
  key: { root: number; rootName: string; scale: ScaleId; scaleName: string; harmonicScale: ScaleId; sharps: boolean };
  tempo: number;
  meter: Meter;
  barSec: number;
  progressions: Progression[];
  motifs: Motif[];
  primaryMotifId: string;
  instruments: InstrumentSpec[];
  sections: Section[];
  events: NoteEvent[];
  automation: AutomationLane[];
  effects: EffectsSpec;
  timing: {
    sampleRate: number;
    totalSamples: number;
    durationSec: number;
    musicEndTick: number;
    musicEndSec: number;
    tailSec: number;
    finalFadeSec: number;
    /** Planned master fade-out start (preparedFade endings), seconds, or null. */
    fadeStartSec: number | null;
  };
  /** Mix-bus trim (dB) applied before stems/premaster, set by calibration. */
  mixTrimDb: number;
  notes: string[];
}
