/**
 * Stem export: re-renders the calibrated composition (deterministic, so identical
 * to the premaster) with per-group buses captured. Stems are 48 kHz 32-bit float
 * WAVs, sample-aligned and all exactly the master's length.
 *
 * They are PRE-mastering: mastering (EQ, compression, gain, limiting, dither) acts
 * on the sum, so stems sum to the premaster (to float precision), not to the
 * master. Shared delay/reverb returns are delivered as their own "effects" stem
 * rather than being split per instrument.
 */
import { Renderer, STEM_ORDER, type StemName } from '../render/renderer.ts';
import type { Composition } from '../engine/types.ts';
import { SAMPLE_RATE } from '../engine/version.ts';
import { wavHeader, encodeFloat32 } from '../export/wav.ts';

export interface StemWriter { append(bytes: Uint8Array): void }

export const STEM_LABELS: Record<StemName, string> = {
  bass: 'Bass', percussion: 'Percussion', motif: 'Primary motif', melodic: 'Melodic (counter/response)',
  harmony: 'Harmony', texture: 'Textures & atmosphere', effects: 'Effects returns (delay + reverbs)',
};

export function stemBytes(c: Composition): number {
  return 58 + c.timing.totalSamples * 8;
}

export async function renderStems(
  c: Composition,
  makeWriter: (stem: StemName) => Promise<StemWriter>,
  progress: (f: number) => void,
  checkpoint: () => Promise<void> | void,
): Promise<StemName[]> {
  const r = new Renderer(c);
  const active = r.activeStems;
  const writers = new Map<StemName, StemWriter>();
  for (const s of active) {
    const w = await makeWriter(s);
    w.append(wavHeader({ sampleRate: SAMPLE_RATE, channels: 2, bits: 32, float: true }, c.timing.totalSamples));
    writers.set(s, w);
  }
  const CH = 16384;
  const L = new Float32Array(CH), R = new Float32Array(CH);
  const bufs = new Map<StemName, [Float32Array, Float32Array]>();
  for (const s of STEM_ORDER) bufs.set(s, [new Float32Array(CH), new Float32Array(CH)]);
  while (!r.done) {
    const n = r.render(L, R, CH, bufs);
    for (const s of active) { const [a, b] = bufs.get(s)!; writers.get(s)!.append(encodeFloat32(a, b, n)); }
    progress(r.position / c.timing.totalSamples);
    await checkpoint();
  }
  return active;
}
