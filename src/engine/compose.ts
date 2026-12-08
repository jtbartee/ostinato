/**
 * Top-level composition pipeline: settings + seed → canonical Composition.
 * Pure and deterministic; no audio, no DOM. Runs in a Worker, in Node, anywhere.
 */
import { SeedStreams, normalizeSeed } from './rng.ts';
import { generateDNA } from './dna.ts';
import { generateProgressions, HarmonyContext } from './harmony.ts';
import { orchestrate } from './orchestration.ts';
import { generatePrimaryMotif, MotifLibrary, type MotifContext } from './motif.ts';
import { generateCounterMotif } from './counterpoint.ts';
import { planArrangement } from './arrangement.ts';
import { generateGroove, type GroovePlan } from './rhythm.ts';
import { realize } from './realize.ts';
import { generateTitle } from './title.ts';
import { Scale, SCALES } from './theory/scales.ts';
import { pcName, preferSharps } from './theory/pitch.ts';
import { ENGINE_VERSION, MAX_DURATION_SEC, MIN_DURATION_SEC, PPQ, SAMPLE_RATE } from './version.ts';
import type { Composition, EffectsSpec, MusicalDNA, Settings } from './types.ts';
import type { SeedStreams as Streams } from './rng.ts';

export const LEAD_IN_SEC = 0.05;

export function validateSettings(s: Settings): Settings {
  const root = Math.round(s.root);
  if (!(root >= 0 && root <= 11)) throw new Error('Root must be a pitch class 0–11.');
  const durationSec = Math.round(s.durationSec * 1000) / 1000;
  if (!(durationSec >= MIN_DURATION_SEC && durationSec <= MAX_DURATION_SEC)) {
    throw new Error(`Duration must be between ${MIN_DURATION_SEC / 60} and ${MAX_DURATION_SEC / 60} minutes.`);
  }
  if (s.scale !== 'auto' && !SCALES[s.scale]) throw new Error(`Unknown scale ${s.scale}`);
  return { ...s, root, durationSec, seed: normalizeSeed(s.seed) };
}

export function designEffects(dna: MusicalDNA, streams: Streams): EffectsSpec {
  const r = streams.get('effects', 'design');
  const g = dna.grooveFamily;
  const beatOpts: Array<readonly [number, number]> = g === 'dub' ? [[0.75, 4], [1.5, 2], [1, 1], [0.5, 1]]
    : g === 'motorik' ? [[0.5, 3], [0.75, 3], [1 / 3, 1], [1, 1]]
    : g === 'beatless' ? [[1.5, 3], [2, 2], [1, 2], [0.75, 1]]
    : [[0.75, 3], [0.5, 2], [1, 2], [2 / 3, 1]];
  let beats = r.weighted(beatOpts);
  const maxBeats = (1.9 * dna.tempo) / 60;
  if (beats > maxBeats) beats = beats / 2;
  const mode = r.weighted([['pingpong', 3], ['poly', 2], ['async', 1.5]] as const);
  let beatsR = mode === 'pingpong' ? beats : mode === 'poly' ? r.pick(beatOpts.map(([b]) => b).filter((b) => b !== beats && b <= maxBeats)) ?? beats : beats * r.range(1.02, 1.06);
  if (!(beatsR > 0)) beatsR = beats;
  const space = dna.mood.space;
  const dub = g === 'dub' ? 1 : 0;
  const R = (lo: number, hi: number) => Math.round(r.range(lo, hi) * 1000) / 1000;
  return {
    delay: {
      beats, beatsR: Math.round(beatsR * 10000) / 10000,
      feedback: Math.min(0.72, 0.22 + dna.production.delayFeedback * 0.45 + dub * 0.05),
      lowCut: R(180, 450), highCut: dub ? R(1800, 3500) : R(2600, 5200),
      diffusion: Math.round(dna.psychedelicModulation * r.range(0.1, 0.6) * 1000) / 1000,
      modDepth: R(0.3, 2.5), drive: R(0.1, 0.35),
    },
    near: { size: R(0.25, 0.5), decay: R(0.7, 1.6), damping: R(0.35, 0.6), preDelayMs: R(6, 18), width: R(0.7, 1), mod: R(0.1, 0.3) },
    far: {
      size: R(0.6, 1), decay: Math.round((2.2 + space * 6 + r.bi() * 0.6) * 100) / 100, damping: R(0.4, 0.7),
      preDelayMs: R(18, 60), width: R(0.85, 1), mod: R(0.3, 0.7),
    },
    returns: { delay: R(0.5, 0.8), near: R(0.6, 0.85), far: R(0.5, 0.85) },
  };
}

export function compose(input: Settings): Composition {
  const settings = validateSettings(input);
  const streams = new SeedStreams(settings.seed);
  const dna = generateDNA(settings, streams);
  const minorish = SCALES[dna.scale].tonicQuality === 'minor';
  const sharps = preferSharps(settings.root, minorish);
  const mel = new Scale(settings.root, dna.scale);
  const progressions = generateProgressions(dna, streams, sharps);
  const harm = new HarmonyContext(settings.root, dna.harmonicScale, dna.harmonic.complexity, sharps);
  const instruments = orchestrate(dna, streams);

  const motifCtx: MotifContext = { meter: dna.meter, scaleSize: mel.size, tempo: dna.tempo };
  const primary = generatePrimaryMotif(dna, motifCtx, streams.get('motif', 'primary'));
  const library = new MotifLibrary(primary);
  let counterMotifId: string | null = null;
  if (instruments.some((x) => x.role === 'counter')) {
    const cm = generateCounterMotif(primary, progressions[0], mel, dna.meter, streams.get('counterpoint'));
    if (cm) counterMotifId = library.add(cm).id;
  }

  const effects = designEffects(dna, streams);
  const barSec = (dna.meter.stepsPerBar * 60) / dna.tempo / 4;
  const duration = settings.durationSec;
  const fadeEnding = dna.ending === 'preparedFade';
  const tailSec = fadeEnding ? 1.2 : Math.min(duration * 0.2, Math.max(3.5, effects.far.decay * 0.75 + 1.2));
  const musicBars = Math.max(2, Math.floor((duration - LEAD_IN_SEC - tailSec) / barSec));
  const ticksPerSec = (dna.tempo / 60) * PPQ;
  const barTicks = dna.meter.stepsPerBar * (PPQ / 4);
  const musicEndTick = musicBars * barTicks;

  const sections = planArrangement({
    dna, durationSec: duration, barSec, musicBars, progressions, instruments, library, motifCtx, counterMotifId,
  }, streams);

  const grooves: (GroovePlan | null)[] = instruments.map((inst) => {
    if (inst.algo !== 'drum' || !inst.kit) return null;
    const fam = inst.role === 'accent' ? 'beatless' : inst.role === 'rhythmSecondary' && dna.grooveFamily !== 'microsound' && dna.grooveFamily !== 'interlocking'
      ? (['broken', 'downtempo'].includes(dna.grooveFamily) ? 'interlocking' : 'microsound') : dna.grooveFamily;
    return generateGroove(fam, dna.meter, dna.rhythmicDensity, inst.kit.map((p) => p.type), streams.get('percussion', inst.id));
  });

  const { events, automation } = realize({ dna, instruments, sections, progressions, library, mel, harm, grooves, streams, musicEndTick });

  let fadeStartSec: number | null = null;
  if (fadeEnding) {
    const fadeLen = Math.min(20, Math.max(6, duration * 0.08));
    fadeStartSec = Math.max(LEAD_IN_SEC + barSec, duration - fadeLen - 0.4);
    const t0 = Math.round((fadeStartSec - LEAD_IN_SEC) * ticksPerSec);
    const t1 = Math.round((duration - 0.4 - LEAD_IN_SEC) * ticksPerSec);
    automation.push({ inst: -1, param: 'gain', points: [[t0, 0], [t1, -60]] });
  }

  const sectionsOut = sections.map(({ subform, unitProgressions, unitBars, ...s }) => ({ ...s, subform, unitProgressions, unitBars }));
  const notes: string[] = [];
  if (dna.scale !== dna.harmonicScale) notes.push(`Melodic material is restricted to ${SCALES[dna.scale].name}; harmony draws on its ${SCALES[dna.harmonicScale].name} parent.`);
  if (dna.repetition.strategy === 'phase-shift') notes.push('The primary motif runs on its own cycle length and phase-shifts against the bar.');

  return {
    engineVersion: ENGINE_VERSION,
    settings,
    seed: settings.seed,
    title: generateTitle(streams.get('title'), dna),
    dna,
    key: { root: settings.root, rootName: pcName(settings.root, sharps), scale: dna.scale, scaleName: SCALES[dna.scale].name, harmonicScale: dna.harmonicScale, sharps },
    tempo: dna.tempo,
    meter: dna.meter,
    barSec,
    progressions,
    motifs: library.motifs,
    primaryMotifId: primary.id,
    instruments,
    sections: sectionsOut,
    events,
    automation,
    effects,
    timing: {
      sampleRate: SAMPLE_RATE,
      totalSamples: Math.round(duration * SAMPLE_RATE),
      durationSec: duration,
      musicEndTick,
      musicEndSec: LEAD_IN_SEC + musicEndTick / ticksPerSec,
      tailSec: Math.round((duration - LEAD_IN_SEC - musicEndTick / ticksPerSec) * 1000) / 1000,
      finalFadeSec: Math.min(2, Math.max(0.5, tailSec * 0.35)),
      fadeStartSec,
    },
    mixTrimDb: 0,
    notes,
  };
}

/** Convert ticks to seconds for a composition (including the lead-in). */
export function tickToSec(c: Composition, tick: number): number {
  return LEAD_IN_SEC + (tick / PPQ) * (60 / c.tempo);
}

export { type Streams };
