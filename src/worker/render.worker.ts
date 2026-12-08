/// <reference lib="webworker" />
/**
 * Render worker: runs the whole pipeline off the main thread, reports real
 * progress per stage, honours cancellation between chunks, and returns Blobs.
 */
import { runPipeline, STAGES, CancelledError, masterFilename, type Stage, type PipelineResult } from '../pipeline/pipeline.ts';
import { MemorySpool, OpfsSpool, NullSink, type PremasterSink } from '../pipeline/spool.ts';
import { renderStems, STEM_LABELS, type StemWriter } from '../pipeline/stems.ts';
import { buildCompositionJson } from '../export/json.ts';
import { buildMidi } from '../export/midi.ts';
import type { Composition } from '../engine/types.ts';
import type { StemName } from '../render/renderer.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let cancelled = new Set<number>();
let last: { id: number; result: PipelineResult } | null = null;

const post = (m: FromWorker, transfer: Transferable[] = []) => ctx.postMessage(m, transfer);
const totalW = STAGES.reduce((a, s) => a + s.weight, 0);
const before: Record<string, number> = {};
{ let acc = 0; for (const s of STAGES) { before[s.id] = acc; acc += s.weight; } }

/** Yield to the event loop so 'cancel' messages are processed. */
const yieldNow = () => new Promise<void>((res) => setTimeout(res, 0));

async function makeSink(c: Composition): Promise<PremasterSink> {
  const opfs = await OpfsSpool.create(`premaster-${c.seed}-${Date.now()}.f32`);
  if (opfs) return opfs;
  // Without OPFS keep up to ~15 minutes in memory (≈ 350 MB); beyond that re-render.
  if (c.timing.durationSec <= 900) return new MemorySpool();
  return new NullSink(c);
}

async function generate(id: number, msg: Extract<ToWorker, { type: 'generate' }>) {
  let lastPost = 0;
  const res = await runPipeline(msg.settings, makeSink, {
    progress(stage: Stage, f: number, detail?: string) {
      const now = performance.now();
      if (now - lastPost < 60 && f < 1 && f > 0) return;
      lastPost = now;
      const st = STAGES.find((s) => s.id === stage)!;
      post({ type: 'progress', id, stage, fraction: f, detail, overall: (before[stage] + st.weight * f) / totalW });
    },
    async checkpoint() {
      await yieldNow();
      if (cancelled.has(id)) throw new CancelledError();
    },
    onPeaks(peaks, fromSec) { post({ type: 'peaks', id, peaks, fromSec }); },
  });
  const c = res.composition;
  const wav = new Blob(res.wav as BlobPart[], { type: 'audio/wav' });
  res.wav = [];
  const json = buildCompositionJson(res);
  const jsonText = JSON.stringify(json, null, 1);
  const midi = new Blob([buildMidi(c) as BlobPart], { type: 'audio/midi' });
  last = { id, result: res };
  post({ type: 'done', id, wav, midi, jsonText, summary: { title: c.title, filename: masterFilename(c), json }, spool: res.mastering.spool });
}

async function stems(id: number) {
  if (!last) throw new Error('Generate a piece first.');
  const c = last.result.composition;
  const root = await navigator.storage?.getDirectory?.().catch(() => null) ?? null;
  type H = FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<{ write(b: ArrayBufferView, o?: { at?: number }): number; flush(): void; close(): void }> };
  const files: { name: StemName; finish: () => Promise<Blob> }[] = [];
  let storage = 'memory';
  const make = async (stem: StemName): Promise<StemWriter> => {
    const fname = `ostinato-${c.seed}-${stem}.wav`;
    if (root) {
      try {
        const fh = await root.getFileHandle(fname, { create: true }) as H;
        if (fh.createSyncAccessHandle) {
          const h = await fh.createSyncAccessHandle();
          let pos = 0;
          storage = 'opfs';
          files.push({ name: stem, finish: async () => { h.flush(); h.close(); return fh.getFile(); } });
          return { append(b) { const w = h.write(b, { at: pos }); if (w !== b.byteLength) throw new Error('Storage quota exceeded while writing stems.'); pos += w; } };
        }
      } catch { /* fall back to memory */ }
    }
    const parts: Uint8Array[] = [];
    files.push({ name: stem, finish: async () => new Blob(parts as BlobPart[], { type: 'audio/wav' }) });
    return { append(b) { parts.push(b); } };
  };
  await renderStems(c, make, (f) => post({ type: 'progress', id, stage: 'stems', fraction: f, overall: f }), async () => {
    await yieldNow();
    if (cancelled.has(id)) throw new CancelledError();
  });
  const out = [];
  for (const f of files) { const file = await f.finish(); out.push({ name: f.name, label: STEM_LABELS[f.name], file, bytes: file.size }); }
  post({ type: 'stemsDone', id, stems: out, storage });
}

/** Remove spool/stem files left in OPFS by earlier sessions. */
(async () => {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return;
    const names: string[] = [];
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    for (const n of names) if (n.startsWith('premaster-') || n.startsWith('ostinato-')) await root.removeEntry(n).catch(() => undefined);
  } catch { /* OPFS unavailable */ }
})();

ctx.onmessage = async (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (msg.type === 'cancel') { cancelled.add(msg.id); return; }
  try {
    if (msg.type === 'generate') await generate(msg.id, msg);
    else if (msg.type === 'stems') await stems(msg.id);
  } catch (err) {
    if (err instanceof CancelledError) post({ type: 'cancelled', id: msg.id });
    else post({ type: 'error', id: msg.id, message: err instanceof Error ? `${err.message}` : String(err) });
  } finally {
    cancelled = new Set([...cancelled].filter((x) => x > msg.id));
  }
};
