/**
 * Musical DNA: the hierarchical identity of a composition, decided before any note.
 *
 * Dependency order (each stage reads earlier decisions):
 *   ecosystem blend → mood → groove family → tempo → meter/swing → scale →
 *   harmonic strategy & rhythm → motif identity → space/production →
 *   repetition & variation strategy → opening / journey / ending.
 */
import type { SeedStreams } from './rng.ts';
import { blendWeights, ECOSYSTEMS, ECOSYSTEM_IDS, GROOVE_TEMPO, type EcosystemProfile, type Weights } from './ecosystems.ts';
import type {
  EcosystemId, EndingStrategy, GrooveFamily, HarmonicStrategy, JourneyShape, Meter, MotifKind, MusicalDNA,
  OpeningBehavior, Settings, TransitionKind,
} from './types.ts';
import { SCALES, type ScaleId } from './theory/scales.ts';

export const METERS: Record<string, Meter> = {
  '4/4': { label: '4/4', stepsPerBar: 16, groups: [4, 4, 4, 4] },
  '3/4': { label: '3/4', stepsPerBar: 12, groups: [4, 4, 4] },
  '6/8': { label: '6/8', stepsPerBar: 12, groups: [6, 6] },
  '5/4': { label: '5/4', stepsPerBar: 20, groups: [4, 4, 4, 4, 4] },
  '7/8': { label: '7/8', stepsPerBar: 14, groups: [4, 4, 6] },
};

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function generateDNA(settings: Settings, streams: SeedStreams): MusicalDNA {
  const id = streams.get('identity');

  // 1. Ecosystem blend
  let primary: EcosystemId;
  if (settings.character !== 'unrestricted') primary = settings.character;
  else primary = id.pick(ECOSYSTEM_IDS);
  const ecosystems: Partial<Record<EcosystemId, number>> = { [primary]: 1 };
  const compat = ECOSYSTEMS[primary].compatible.slice();
  const nSecondary = id.weighted([[0, 2], [1, 4], [2, 2]] as const);
  for (let i = 0; i < nSecondary && compat.length > 0; i++) {
    const k = id.int(0, compat.length - 1);
    const eco = compat.splice(k, 1)[0];
    ecosystems[eco] = settings.character !== 'unrestricted' ? id.range(0.12, 0.32) : id.range(0.15, 0.45);
  }
  const ecoList = (Object.keys(ecosystems) as EcosystemId[]).sort();
  const total = ecoList.reduce((s, e) => s + (ecosystems[e] ?? 0), 0);
  for (const e of ecoList) ecosystems[e] = (ecosystems[e] ?? 0) / total;
  const profiles: Array<[EcosystemProfile, number]> = ecoList.map((e) => [ECOSYSTEMS[e], ecosystems[e] ?? 0]);
  const blendNum = (f: (p: EcosystemProfile) => number) => profiles.reduce((s, [p, w]) => s + f(p) * w, 0);
  const blendW = <K extends string>(f: (p: EcosystemProfile) => Weights<K>) =>
    blendWeights<K>(profiles.map(([p, w]) => [f(p), w]));

  // 2. Mood
  const m = (k: keyof EcosystemProfile['mood'], spread = 0.15) => clamp01(blendNum((p) => p.mood[k]) + id.bi() * spread);
  const mood = {
    valence: m('valence', 0.2), energy: m('energy'), warmth: m('warmth', 0.1), brightness: m('brightness'),
    psychedelia: m('psychedelia'), dust: m('dust', 0.2), space: m('space', 0.12),
  };

  // 3. Groove family
  const grooveRng = streams.get('groove');
  const grooveW = blendW((p) => p.grooves);
  const grooveFamily = grooveRng.weightedRecord<GrooveFamily>(grooveW);

  // 4. Tempo: groove region intersected (softly) with the ecosystem region.
  const tempoRng = streams.get('tempo');
  const [gLo, gHi] = GROOVE_TEMPO[grooveFamily];
  const eLo = blendNum((p) => p.tempo[0]);
  const eHi = blendNum((p) => p.tempo[1]);
  let lo = Math.max(gLo, eLo - 8);
  let hi = Math.min(gHi, eHi + 8);
  if (lo > hi - 4) { lo = gLo; hi = gHi; }
  // Energy biases the draw toward the upper or lower part of the region.
  const t = clamp01(tempoRng.next() * 0.75 + mood.energy * 0.25);
  const tempo = Math.round(lo + (hi - lo) * t);

  // 5. Meter and swing
  const meterW = blendW((p) => p.meters);
  if (['motorik', 'dub', 'broken'].includes(grooveFamily)) {
    for (const k of Object.keys(meterW)) if (k !== '4/4') meterW[k] = (meterW[k] ?? 0) * 0.15;
  }
  const meter = METERS[grooveRng.weightedRecord(meterW)];
  const swingRange: Record<GrooveFamily, [number, number]> = {
    motorik: [0, 0.04], dub: [0.06, 0.2], downtempo: [0.06, 0.22], microsound: [0, 0.1], broken: [0.04, 0.18],
    minimalPulse: [0, 0.12], beatless: [0, 0], interlocking: [0, 0.12],
  };
  const swing = meter.label === '6/8' ? 0 : grooveRng.range(...swingRange[grooveFamily]);

  // 6. Scale
  let scale: ScaleId;
  const scaleAuto = settings.scale === 'auto';
  if (settings.scale !== 'auto') scale = settings.scale;
  else {
    const sw = blendW((p) => p.scales);
    for (const k of Object.keys(sw) as ScaleId[]) {
      const b = SCALES[k].brightness;
      sw[k] = (sw[k] ?? 0) * (0.35 + 1.3 * (1 - Math.abs(b - mood.valence)));
    }
    scale = id.weightedRecord(sw);
  }
  let harmonicScale: ScaleId = scale;
  if (scale === 'majorPentatonic') {
    harmonicScale = id.weighted([['ionian', 2], ['mixolydian', 1.5 + (1 - mood.valence)], ['lydian', 0.6 + mood.brightness]] as const);
  } else if (scale === 'minorPentatonic') {
    harmonicScale = id.weighted([['dorian', 1 + mood.valence * 2], ['aeolian', 1 + (1 - mood.valence) * 2]] as const);
  }

  // 7. Harmony
  const harm = streams.get('harmony');
  const hw = blendW((p) => p.harmonic);
  if (settings.durationSec < 150) { hw.drift = (hw.drift ?? 0) * 0.4; hw.stasis = (hw.stasis ?? 0) * 0.8; }
  if (settings.durationSec > 600) { hw.drift = (hw.drift ?? 0) * 1.5; hw.cycle = (hw.cycle ?? 0) * 1.2; }
  const strategy = harm.weightedRecord<HarmonicStrategy>(hw);
  const complexity = clamp01(blendNum((p) => p.complexity) + harm.bi() * 0.25);
  const slowness = tempo > 105 ? 2 : tempo > 85 ? 1.5 : 1;
  const barsPerChord = Math.min(strategy === 'drift' ? 8 : 4, Math.max(1, Math.round(harm.weighted([[1, 2], [2, 4], [4, 2]] as const) * slowness * (strategy === 'drift' ? 1.5 : 1))));
  const cadential = harm.range(0.2, 0.9);

  // 8. Motif identity
  const motifRng = streams.get('motif');
  const mk = blendW((p) => p.motifKinds);
  if (grooveFamily === 'beatless') { mk.syncopated = (mk.syncopated ?? 0) * 0.2; mk.bassFigure = (mk.bassFigure ?? 0) * 0.3; mk.textural = (mk.textural ?? 0) + 1; }
  if (grooveFamily === 'motorik') { mk.arpeggio = (mk.arpeggio ?? 0) + 1; mk.bassFigure = (mk.bassFigure ?? 0) + 1; }
  if (grooveFamily === 'dub') { mk.chordGesture = (mk.chordGesture ?? 0) + 1; }
  const kind = motifRng.weightedRecord<MotifKind>(mk);
  const spb = meter.stepsPerBar;
  const cycleOptions: Record<MotifKind, Array<readonly [number, number]>> = {
    cell: [[spb / 2, 2], [6, 2], [spb, 2], [10, 1], [12, 1], [3 * spb / 4, 1]],
    phrase: [[spb, 2], [2 * spb, 4], [spb + spb / 2, 1]],
    arpeggio: [[spb, 3], [spb / 2, 2], [12, 1.5], [10, 1], [2 * spb, 1]],
    syncopated: [[spb, 3], [2 * spb, 2], [12, 1]],
    bassFigure: [[spb, 3], [2 * spb, 2], [spb / 2, 1], [12, 1]],
    chordGesture: [[spb, 3], [2 * spb, 2]],
    textural: [[2 * spb, 2], [4 * spb, 2], [3 * spb, 1]],
    callResponse: [[2 * spb, 3], [4 * spb, 1]],
  };
  const cycleSteps = Math.max(3, Math.round(motifRng.weighted(cycleOptions[kind])));
  const motifRegister = kind === 'bassFigure' ? 'low' : motifRng.weighted([['mid', 3], ['high', 2], ['low', 0.5]] as const);
  const persistence = motifRng.range(0.55, 0.95);

  // 9. Space, density, production
  const fx = streams.get('effects');
  const atmosphericDensity = clamp01(blendNum((p) => p.atmosphere) + fx.bi() * 0.2);
  const spatialDepth = clamp01(mood.space * 0.8 + fx.next() * 0.2);
  const psychedelicModulation = clamp01(mood.psychedelia * 0.8 + fx.bi() * 0.2);
  const dynamicRange = clamp01(0.35 + (1 - mood.energy) * 0.4 + fx.bi() * 0.15);
  const arrangementComplexity = clamp01(blendNum((p) => p.density) * 0.5 + complexity * 0.3 + id.next() * 0.3);
  const rhythmicDensity = clamp01(blendNum((p) => p.density) + grooveRng.bi() * 0.2 + (grooveFamily === 'beatless' ? -0.3 : 0));
  const registerSpread = clamp01(id.range(0.3, 0.9));
  const pr = (k: keyof EcosystemProfile['production'], s = 0.15) => clamp01(blendNum((p) => p.production[k]) + fx.bi() * s);
  const production = {
    tape: pr('tape', 0.2), saturation: pr('saturation'), noise: pr('noise', 0.2), detune: pr('detune'),
    air: pr('air'), delayFeedback: pr('delayFeedback', 0.1),
  };

  // 10. Repetition & variation
  const dev = streams.get('development');
  const familiarity = dev.range(0.7, 0.88);
  const surprise = dev.range(0.03, 0.08);
  const variation = 1 - familiarity - surprise;
  const repStrategy = dev.weighted([
    ['strict-loop', 1.5], ['phase-shift', meter.stepsPerBar % 4 === 0 && cycleSteps % meter.stepsPerBar !== 0 ? 3 : 1],
    ['evolving-loop', 2.5], ['call-response', kind === 'callResponse' ? 3 : 0.8], ['accumulative', 1.5],
  ] as const);
  const allOps = ['displace', 'transpose', 'octave', 'augment', 'diminish', 'fragment', 'ornament', 'substitute',
    'extend', 'contract', 'contour', 'invert', 'articulate', 'thin', 'accent'];
  const variationStrategy: string[] = [];
  const opPool = dev.shuffle(allOps.slice());
  const nOps = dev.int(3, 6);
  for (let i = 0; i < nOps; i++) variationStrategy.push(opPool[i]);

  // 11. Transitions, opening, journey, ending
  const arr = streams.get('arrangement');
  const tw = blendW((p) => p.transitions) as Partial<Record<TransitionKind, number>>;
  for (const k of Object.keys(tw) as TransitionKind[]) tw[k] = (tw[k] ?? 0) * arr.range(0.5, 1.5);
  if (grooveFamily === 'beatless') tw.fill = 0;

  const openingW: Partial<Record<OpeningBehavior, number>> = {
    emergence: 2, immediate: 1.5 + mood.energy * 2, dense: 0.6 + mood.energy, sparseMotif: 2, rhythmFirst: grooveFamily === 'beatless' ? 0 : 1.5,
    droneFirst: 0.6 + atmosphericDensity * 2, bassFirst: 1,
  };
  const opening = arr.weightedRecord(openingW);
  const journeyW: Partial<Record<JourneyShape, number>> = {
    arc: 2, multiPeak: 1.5 + (settings.durationSec > 360 ? 1.5 : 0), plateau: 1.5 + (1 - mood.energy), descent: opening === 'dense' ? 3 : 0.8,
    ascent: opening === 'emergence' || opening === 'sparseMotif' ? 2 : 1, wave: 1.5, terraced: 1.2, alternating: 1.2,
    through: 0.8 + complexity,
  };
  const journey: JourneyShape[] = [arr.weightedRecord(journeyW)];
  if (settings.durationSec > 240 && arr.chance(0.55)) {
    delete journeyW[journey[0]];
    journey.push(arr.weightedRecord(journeyW));
  }
  const ew = blendW((p) => p.endings) as Partial<Record<EndingStrategy, number>>;
  const allEndings: EndingStrategy[] = ['dissolution', 'rhythmicReduction', 'motifReturn', 'harmonicResolution', 'sustainedChord',
    'texturalDisappearance', 'finalAccent', 'atmospheric', 'decayingPhrase', 'openEnded', 'preparedFade'];
  for (const e of allEndings) ew[e] = (ew[e] ?? 0) + 0.35; // every ending remains possible
  if (grooveFamily === 'beatless') { ew.rhythmicReduction = 0; ew.finalAccent = (ew.finalAccent ?? 0) * 0.3; }
  if (journey.includes('descent')) ew.dissolution = (ew.dissolution ?? 0) + 1;
  const ending = arr.weightedRecord(ew);

  const emotionalCharacter = describeMood(mood, scale);

  return {
    ecosystems, primaryEcosystem: primary, mood, emotionalCharacter,
    root: settings.root, scale, harmonicScale, scaleAuto,
    tempo, meter, swing, grooveFamily, rhythmicDensity,
    harmonic: { strategy, complexity, barsPerChord, cadential },
    motif: { kind, cycleSteps, persistence, register: motifRegister },
    registerSpread, atmosphericDensity, spatialDepth, psychedelicModulation, dynamicRange, arrangementComplexity,
    repetition: { familiarity, variation, surprise, strategy: repStrategy },
    variationStrategy, transitionWeights: tw, production, opening, journey, ending,
  };
}

function describeMood(m: MusicalDNA['mood'], scale: ScaleId): string {
  const minorish = SCALES[scale].tonicQuality === 'minor';
  const words: string[] = [];
  if (m.energy < 0.3) words.push(m.space > 0.7 ? 'suspended' : 'still');
  else if (m.energy > 0.62) words.push(m.psychedelia > 0.6 ? 'propulsive' : 'buoyant');
  else words.push(m.psychedelia > 0.65 ? 'hypnotic' : 'unhurried');
  if (minorish) words.push(m.warmth > 0.65 ? 'nocturnal' : m.valence > 0.5 ? 'wistful' : 'submerged');
  else words.push(m.brightness > 0.6 ? 'sunlit' : m.dust > 0.55 ? 'nostalgic' : 'serene');
  if (m.space > 0.8) words.push('vast');
  else if (m.dust > 0.65) words.push('dusty');
  return words.join(', ');
}
