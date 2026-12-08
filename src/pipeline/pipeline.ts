/**
 * The full generation pipeline, shared by the browser worker and Node tools:
 *
 *   1 compose      settings + seed → Composition (deterministic)
 *   2 calibrate    per-instrument isolated renders → gains, mix trim
 *   3 premaster    float render → spool, streaming analysis (BS.1770, true peak, …)
 *   4 decide       adaptive mastering decisions from the analysis
 *   5 master       spool → EQ/comp/gain/true-peak limiter → TPDF dither → 24-bit WAV,
 *                  analysing the exact integers being written
 *   6 verify       compare with targets; at most two bounded gain/ceiling corrections
 *
 * Progress is real: each stage reports the fraction of its own work completed.
 */
import { compose } from '../engine/compose.ts';
import { SeedStreams } from '../engine/rng.ts';
import { ENGINE_VERSION, SAMPLE_RATE } from '../engine/version.ts';
import type { Composition, Settings } from '../engine/types.ts';
import { calibrate, applyCalibration, type CalibrationResult } from '../render/calibrate.ts';
import { Renderer } from '../render/renderer.ts';
import { Analyzer, type AnalysisReport } from '../master/analysis.ts';
import { decideMastering, MasterChain, TP_CEILING_DBTP, type MasteringDecision } from '../master/master.ts';
import { wavHeader, encodePcm24 } from '../export/wav.ts';
import type { PremasterSink, PremasterSource } from './spool.ts';

export type Stage = 'compose' | 'calibrate' | 'premaster' | 'decide' | 'master' | 'verify' | 'package';
export const STAGES: { id: Stage; label: string; weight: number }[] = [
  { id: 'compose', label: 'Composing', weight: 1 },
  { id: 'calibrate', label: 'Calibrating instruments', weight: 4 },
  { id: 'premaster', label: 'Rendering premaster', weight: 60 },
  { id: 'decide', label: 'Analysing mix', weight: 1 },
  { id: 'master', label: 'Mastering & encoding', weight: 26 },
  { id: 'verify', label: 'Verifying export', weight: 6 },
  { id: 'package', label: 'Packaging', weight: 2 },
];

export interface Hooks {
  progress(stage: Stage, fraction: number, detail?: string): void;
  /** Called between chunks; may await to keep a UI responsive. Throw to cancel. */
  checkpoint(): Promise<void> | void;
  /** Optional: receive the live mastered audio peak envelope for visualisation. */
  onPeaks?(peaks: Float32Array, fromSec: number): void;
}

export interface MasterPassResult {
  report: AnalysisReport;
  limiterMaxGrDb: number;
  limiterSamplesOver1dB: number;
  compressorMaxGrDb: number;
  chunks: Uint8Array[];
}

export interface PipelineResult {
  composition: Composition;
  calibration: CalibrationResult[];
  premaster: AnalysisReport;
  decision: MasteringDecision;
  master: AnalysisReport;
  mastering: {
    appliedGainDb: number;
    limiterCeilingDb: number;
    limiterMaxGrDb: number;
    limiterSamplesOver1dB: number;
    compressorMaxGrDb: number;
    corrections: { reason: string; gainDb: number; ceilingDb: number }[];
    targetMet: { loudness: boolean; truePeak: boolean; duration: boolean };
    spool: string;
  };
  wav: Uint8Array[];
  wavBytes: number;
  timingsMs: Record<string, number>;
}

const CHUNK = 16384;

export class CancelledError extends Error { constructor() { super('Cancelled'); this.name = 'CancelledError'; } }

export async function runPipeline(
  settings: Settings,
  makeSink: (c: Composition) => Promise<PremasterSink>,
  hooks: Hooks,
): Promise<PipelineResult> {
  const t: Record<string, number> = {};
  let t0 = performance.now();
  hooks.progress('compose', 0);
  const raw = compose(settings);
  hooks.progress('compose', 1);
  t.compose = performance.now() - t0;
  await hooks.checkpoint();

  // 2 ─ calibration
  t0 = performance.now();
  const cal = calibrate(raw, (f) => hooks.progress('calibrate', f));
  const comp = applyCalibration(raw, cal);
  t.calibrate = performance.now() - t0;
  await hooks.checkpoint();

  // 3 ─ premaster render + analysis
  t0 = performance.now();
  const sink = await makeSink(comp);
  const r = new Renderer(comp);
  const pre = new Analyzer(SAMPLE_RATE);
  const L = new Float32Array(CHUNK), R = new Float32Array(CHUNK);
  const total = comp.timing.totalSamples;
  try {
    while (!r.done) {
      const n = r.render(L, R, CHUNK);
      pre.push(L, R, n);
      sink.write(L, R, n);
      hooks.progress('premaster', r.position / total, `${fmtTime(r.position / SAMPLE_RATE)} / ${fmtTime(total / SAMPLE_RATE)}`);
      await hooks.checkpoint();
    }
  } catch (e) {
    sink.finish().dispose(); // release spool storage on cancel/error
    throw e;
  }
  const preReport = pre.report();
  preReport.invalidSamples += r.invalidSamples;
  const source = sink.finish();
  t.premaster = performance.now() - t0;

  // 4 ─ decisions
  hooks.progress('decide', 0);
  const decision = decideMastering(preReport, comp.dna);
  hooks.progress('decide', 1);
  await hooks.checkpoint();

  // 5/6 ─ master pass with verification and bounded correction
  t0 = performance.now();
  let gainDb = decision.gainDb;
  let ceiling = decision.limiterCeilingDb;
  const corrections: PipelineResult['mastering']['corrections'] = [];
  let pass: MasterPassResult | null = null;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      source.rewind();
      pass = await masterPass(comp, source, { ...decision, limiterCeilingDb: ceiling }, gainDb, hooks, attempt);
      const m = pass.report;
      const dL = decision.targetLufs - m.integratedLufs;
      const over = m.truePeakDbtp - TP_CEILING_DBTP;
      hooks.progress('verify', (attempt + 1) / 3);
      if (Math.abs(dL) <= 0.5 && over <= 0) break;
      if (attempt === 2) break;
      if (over > 0) { ceiling -= over + 0.1; corrections.push({ reason: `true peak ${m.truePeakDbtp.toFixed(2)} dBTP above ${TP_CEILING_DBTP}`, gainDb, ceilingDb: ceiling }); }
      if (Math.abs(dL) > 0.5) {
        // Never chase loudness into more limiting than planned: cap upward moves at +1.5 dB.
        gainDb += Math.max(-3, Math.min(1.5, dL));
        corrections.push({ reason: `integrated ${m.integratedLufs.toFixed(2)} LUFS vs target ${decision.targetLufs}`, gainDb, ceilingDb: ceiling });
      }
    }
  } finally {
    source.dispose();
  }
  t.master = performance.now() - t0;
  hooks.progress('verify', 1);

  // 7 ─ package
  hooks.progress('package', 0);
  const m = pass!.report;
  const header = wavHeader({ sampleRate: SAMPLE_RATE, channels: 2, bits: 24, float: false }, total);
  const wav = [header, ...pass!.chunks];
  const wavBytes = wav.reduce((a, b) => a + b.byteLength, 0);
  hooks.progress('package', 1);
  return {
    composition: comp,
    calibration: cal,
    premaster: preReport,
    decision,
    master: m,
    mastering: {
      appliedGainDb: Math.round(gainDb * 100) / 100,
      limiterCeilingDb: Math.round(ceiling * 100) / 100,
      limiterMaxGrDb: Math.round(pass!.limiterMaxGrDb * 100) / 100,
      limiterSamplesOver1dB: pass!.limiterSamplesOver1dB,
      compressorMaxGrDb: Math.round(pass!.compressorMaxGrDb * 100) / 100,
      corrections,
      targetMet: {
        loudness: Math.abs(m.integratedLufs - decision.targetLufs) <= 0.5,
        truePeak: m.truePeakDbtp <= TP_CEILING_DBTP,
        duration: m.samples === total,
      },
      spool: source.kind,
    },
    wav,
    wavBytes,
    timingsMs: t,
  };
}

async function masterPass(comp: Composition, src: PremasterSource, d: MasteringDecision, gainDb: number, hooks: Hooks, attempt: number): Promise<MasterPassResult> {
  const total = comp.timing.totalSamples;
  const chain = new MasterChain(SAMPLE_RATE, d, gainDb, new SeedStreams(comp.seed).get('dither'));
  const an = new Analyzer(SAMPLE_RATE);
  const lat = chain.latency;
  const L = new Float32Array(CHUNK), R = new Float32Array(CHUNK);
  const qL = new Int32Array(CHUNK), qR = new Int32Array(CHUNK);
  const fL = new Float32Array(CHUNK), fR = new Float32Array(CHUNK);
  const tmp = new Float64Array(2);
  const chunks: Uint8Array[] = [];
  let inPos = 0, outPos = 0, k = 0;
  const peaks = new Float32Array(Math.ceil(CHUNK / 4800) + 1);
  while (outPos < total) {
    const n = Math.min(CHUNK, total - inPos);
    if (n > 0) src.read(L, R, n);
    const feed = n > 0 ? n : Math.min(CHUNK, total + lat - inPos);
    k = 0;
    for (let i = 0; i < feed; i++) {
      const l = i < n ? L[i] : 0, r = i < n ? R[i] : 0;
      chain.process(l, r, tmp);
      if (inPos + i >= lat && outPos < total) {
        const a = chain.quantize(tmp[0]), b = chain.quantize(tmp[1]);
        qL[k] = a; qR[k] = b;
        fL[k] = a / 8388608; fR[k] = b / 8388608;
        k++; outPos++;
      }
    }
    inPos += feed;
    if (k > 0) {
      an.push(fL, fR, k);
      chunks.push(encodePcm24(qL, qR, k));
      if (hooks.onPeaks && attempt === 0) {
        peaks.fill(0);
        for (let i = 0; i < k; i++) { const j = Math.floor(i / 4800); const a = Math.max(Math.abs(fL[i]), Math.abs(fR[i])); if (a > peaks[j]) peaks[j] = a; }
        hooks.onPeaks(peaks.slice(0, Math.ceil(k / 4800)), (outPos - k) / SAMPLE_RATE);
      }
    }
    hooks.progress('master', outPos / total, attempt ? `correction pass ${attempt}` : undefined);
    await hooks.checkpoint();
  }
  return {
    report: an.report(),
    limiterMaxGrDb: chain.limiter.maxReductionDb,
    limiterSamplesOver1dB: chain.limiter.samplesOver1dB,
    compressorMaxGrDb: chain.compressorMaxGrDb,
    chunks,
  };
}

export function fmtTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function masterFilename(c: Composition, ext = 'wav'): string {
  const slug = c.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const key = `${c.key.rootName.replace('♯', 's').replace('♭', 'b')}-${c.key.scale}`;
  return `ostinato_${slug}_${key}_${c.seed}.${ext}`;
}

export { ENGINE_VERSION };
