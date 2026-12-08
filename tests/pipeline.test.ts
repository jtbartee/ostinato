import { describe, it, expect } from 'vitest';
import { runPipeline } from '../src/pipeline/pipeline.ts';
import { MemorySpool, NullSink } from '../src/pipeline/spool.ts';
import { decodeWav, wavHeader } from '../src/export/wav.ts';
import { Analyzer } from '../src/master/analysis.ts';
import { buildMidi } from '../src/export/midi.ts';
import { buildCompositionJson } from '../src/export/json.ts';
import { TP_CEILING_DBTP } from '../src/master/master.ts';
import type { Settings } from '../src/engine/types.ts';

const hooks = { progress() {}, checkpoint() {} };
const join = (parts: Uint8Array[]) => { const n = parts.reduce((a, b) => a + b.length, 0); const o = new Uint8Array(n); let p = 0; for (const x of parts) { o.set(x, p); p += x.length; } return o; };

describe('full pipeline: seed → mastered 24-bit WAV', () => {
  const settings: Settings = { root: 2, scale: 'auto', durationSec: 64.5, character: 'motorik', seed: 'PIPE-1' };
  let res: Awaited<ReturnType<typeof runPipeline>>;
  it('runs', async () => { res = await runPipeline(settings, async () => new MemorySpool(), hooks); });

  it('writes a valid 48 kHz / 24-bit / stereo WAV of exactly the requested length', () => {
    const w = decodeWav(join(res.wav));
    expect(w.sampleRate).toBe(48000);
    expect(w.bits).toBe(24);
    expect(w.channels).toBe(2);
    expect(w.frames).toBe(Math.round(64.5 * 48000));
    expect(res.wavBytes).toBe(44 + w.frames * 6);
  });

  it('meets loudness and true-peak targets, verified on the decoded file', () => {
    const w = decodeWav(join(res.wav));
    const a = new Analyzer(48000); a.push(w.L, w.R, w.frames);
    const rep = a.report();
    expect(rep.truePeakDbtp).toBeLessThanOrEqual(TP_CEILING_DBTP);
    expect(Math.abs(rep.integratedLufs - res.decision.targetLufs)).toBeLessThanOrEqual(0.5);
    expect(rep.integratedLufs).toBeGreaterThanOrEqual(-18.5);
    expect(rep.integratedLufs).toBeLessThanOrEqual(-13.5);
    expect(rep.clippedSamples).toBe(0);
    // The pipeline's own verification measured the same integers.
    expect(rep.integratedLufs).toBeCloseTo(res.master.integratedLufs, 2);
  });

  it('re-rendering instead of spooling gives the identical master', async () => {
    const res2 = await runPipeline(settings, async (c) => new NullSink(c), hooks);
    expect(join(res2.wav)).toEqual(join(res.wav));
  });

  it('exports composition JSON and a parseable MIDI file', () => {
    const j = buildCompositionJson(res);
    expect(j.seed).toBe('PIPE-1');
    expect(j.measurements.master.samples).toBe(Math.round(64.5 * 48000));
    expect(JSON.parse(JSON.stringify(j)).events.length).toBe(res.composition.events.length);
    const m = buildMidi(res.composition);
    expect(String.fromCharCode(...m.slice(0, 4))).toBe('MThd');
    expect((m[10] << 8) | m[11]).toBe(res.composition.instruments.length + 1);
  });
});

describe('WAV header', () => {
  it('declares the right sizes for float stems', () => {
    const h = wavHeader({ sampleRate: 48000, channels: 2, bits: 32, float: true }, 1000);
    const v = new DataView(h.buffer);
    expect(v.getUint16(20, true)).toBe(3);
    expect(v.getUint32(h.length - 4, true)).toBe(8000);
  });
});
