/**
 * Render a seed to a mastered WAV from the command line (same pipeline as the app).
 *
 *   node tools/render.ts --seed K7QM-2XRA --root D --scale auto --minutes 5 --character unrestricted [--out out]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runPipeline, masterFilename, fmtTime } from '../src/pipeline/pipeline.ts';
import { MemorySpool } from '../src/pipeline/spool.ts';
import { buildCompositionJson } from '../src/export/json.ts';
import { buildMidi } from '../src/export/midi.ts';
import type { Character, Settings } from '../src/engine/types.ts';
import { freshSeed } from '../src/engine/rng.ts';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS: Record<string, string> = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };
const rootArg = args.get('root') ?? 'D';
const root = NAMES.indexOf(FLATS[rootArg] ?? rootArg);
if (root < 0) throw new Error(`Unknown root ${rootArg}`);
const minutes = Number(args.get('minutes') ?? 3);
const settings: Settings = {
  root,
  scale: (args.get('scale') ?? 'auto') as Settings['scale'],
  durationSec: Math.round(minutes * 60),
  character: (args.get('character') ?? 'unrestricted') as Character,
  seed: args.get('seed') ?? freshSeed(),
};
const outDir = args.get('out') ?? 'out';
mkdirSync(outDir, { recursive: true });

let lastStage = '';
const t0 = performance.now();
const res = await runPipeline(settings, async () => new MemorySpool(), {
  progress(stage, f, detail) {
    if (stage !== lastStage) { process.stdout.write(`\n${stage} `); lastStage = stage; }
    if (Math.random() < 0.05 || f === 1) process.stdout.write(`\r${stage} ${(f * 100).toFixed(0)}% ${detail ?? ''}   `);
  },
  checkpoint() { /* no UI */ },
});
const c = res.composition;
const name = masterFilename(c);
const total = res.wav.reduce((a, b) => a + b.byteLength, 0);
const buf = new Uint8Array(total);
let o = 0;
for (const ch of res.wav) { buf.set(ch, o); o += ch.byteLength; }
writeFileSync(join(outDir, name), buf);
writeFileSync(join(outDir, name.replace(/\.wav$/, '.json')), JSON.stringify(buildCompositionJson(res), null, 1));
writeFileSync(join(outDir, name.replace(/\.wav$/, '.mid')), buildMidi(c));
const m = res.master, p = res.premaster;
console.log(`\n\n${c.title} — ${c.key.rootName} ${c.key.scaleName}, ${c.tempo} BPM ${c.meter.label}, ${c.dna.grooveFamily}, seed ${c.seed}`);
console.log(`instruments: ${c.instruments.map((x) => `${x.label} (${x.role})`).join(', ')}`);
console.log(`sections: ${c.sections.map((s) => `${s.label}:${s.kind}:${s.bars}`).join(' ')}  ending ${c.dna.ending}`);
console.log(`premaster: ${p.integratedLufs.toFixed(2)} LUFS, TP ${p.truePeakDbtp.toFixed(2)} dBTP, LRA ${p.lra.toFixed(1)}, crest ${p.crestDb.toFixed(1)} dB, corr ${p.correlation.toFixed(2)}`);
console.log(`decision: target ${res.decision.targetLufs} (${res.decision.targetReason}); gain ${res.decision.gainDb.toFixed(2)} dB; eq ${res.decision.eq.map((e) => `${e.type}@${e.freq} ${e.gainDb.toFixed(1)}`).join(', ') || 'none'}; comp ${res.decision.compressor ? 'yes' : 'no'}; ${res.decision.expectedLimiting}`);
console.log(`master: ${m.integratedLufs.toFixed(2)} LUFS, TP ${m.truePeakDbtp.toFixed(2)} dBTP, LRA ${m.lra.toFixed(1)}, limiter max GR ${res.mastering.limiterMaxGrDb} dB, corrections ${res.mastering.corrections.length}, met ${JSON.stringify(res.mastering.targetMet)}`);
console.log(`duration ${fmtTime(m.durationSec)} (${m.samples} samples), clipped ${m.clippedSamples}, invalid ${m.invalidSamples}, trailing silence ${m.trailingSilenceSec.toFixed(2)} s`);
console.log(`timings ${Object.entries(res.timingsMs).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}s`).join(', ')}; total ${((performance.now() - t0) / 1000).toFixed(1)} s`);
console.log(`→ ${join(outDir, name)}`);
