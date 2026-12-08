/**
 * Composition JSON: everything needed to understand (and, with the same engine
 * version, regenerate) a piece — settings, seed, musical DNA, motifs and their
 * lineage, harmony, instruments and patches, arrangement, note events,
 * automation, mix calibration, mastering decisions and the measured results.
 */
import type { PipelineResult } from '../pipeline/pipeline.ts';
import type { AnalysisReport } from '../master/analysis.ts';

const round = (x: number, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

function compactReport(r: AnalysisReport) {
  return {
    durationSec: round(r.durationSec, 4), samples: r.samples,
    integratedLufs: round(r.integratedLufs), maxShortTermLufs: round(r.maxShortTermLufs), maxMomentaryLufs: round(r.maxMomentaryLufs),
    loudnessRangeLu: round(r.lra), truePeakDbtp: round(r.truePeakDbtp), samplePeakDbfs: round(r.samplePeakDbfs),
    rmsDbfs: round(r.rmsDbfs), crestDb: round(r.crestDb), dcOffset: r.dcOffset.map((x) => round(x, 7)),
    balanceDb: round(r.balanceDb), correlation: round(r.correlation, 3), sideToMidDb: round(r.sideToMidDb),
    octaveBandsDb: r.bandsDb.map((x) => round(x, 1)), clippedSamples: r.clippedSamples, invalidSamples: r.invalidSamples,
    leadingSilenceSec: round(r.leadingSilenceSec, 3), trailingSilenceSec: round(r.trailingSilenceSec, 3),
    shortTermLufsPerSecond: r.shortTermSeries,
  };
}

export function buildCompositionJson(res: PipelineResult) {
  const c = res.composition;
  return {
    format: 'ostinato-composition',
    formatVersion: 1,
    engineVersion: c.engineVersion,
    instrument: 'OSTINATO — Jellyfish Lake Instruments',
    seed: c.seed,
    settings: c.settings,
    title: c.title,
    key: c.key,
    tempo: c.tempo,
    meter: c.meter,
    barSec: c.barSec,
    dna: c.dna,
    harmony: c.progressions.map((p) => ({
      id: p.id, strategy: p.strategy, totalBars: p.totalBars,
      chords: p.chords.map((s) => ({ symbol: s.chord.symbol, roman: s.roman, bars: s.bars, kind: s.chord.kind, tension: s.chord.tension, tones: s.chord.tones.map((t) => ({ role: t.role, pc: t.pc })) })),
    })),
    motifs: c.motifs,
    primaryMotifId: c.primaryMotifId,
    instruments: c.instruments,
    arrangement: c.sections,
    events: c.events,
    automation: c.automation,
    effects: c.effects,
    timing: c.timing,
    mix: {
      mixTrimDb: c.mixTrimDb,
      calibration: res.calibration,
      note: 'Each instrument was rendered alone over its busiest excerpt; gainDb sets its K-weighted loudness to its role target relative to the primary motif.',
    },
    mastering: { decision: res.decision, applied: res.mastering },
    measurements: { premaster: compactReport(res.premaster), master: compactReport(res.master) },
    output: { sampleRate: 48000, bitDepth: 24, channels: 2, format: 'WAV PCM', dither: 'TPDF, ±1 LSB, applied once at 24-bit quantisation', bytes: res.wavBytes },
    reproducibility: 'Composition data (everything except measurements and audio bytes) is exactly reproducible from seed + settings with the same engine version. Audio is reproducible within floating-point tolerance across browsers/CPUs; on the same JavaScript engine it is normally bit-identical.',
    notes: c.notes,
  };
}
