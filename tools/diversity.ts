/**
 * Diversity harness: composes N plans (no audio) across seeds, keys, scales,
 * durations and characters, and reports how varied the musical decisions are.
 * It also flags near-duplicate plans (same groove, meter, tempo band, scale,
 * harmonic strategy, motif kind, ending and instrument set).
 *
 *   node tools/diversity.ts [count=100]
 */
import { compose } from '../src/engine/compose.ts';
import { Rng } from '../src/engine/rng.ts';
import { ECOSYSTEM_IDS } from '../src/engine/ecosystems.ts';
import { SCALE_IDS } from '../src/engine/theory/scales.ts';
import type { Character, Composition, Settings } from '../src/engine/types.ts';

const N = Number(process.argv[2] ?? 100);
const r = new Rng('diversity-harness');
const chars: Character[] = ['unrestricted', ...ECOSYSTEM_IDS];
const plans: Composition[] = [];
const t0 = performance.now();
for (let i = 0; i < N; i++) {
  const s: Settings = {
    root: r.int(0, 11),
    scale: r.chance(0.6) ? 'auto' : r.pick(SCALE_IDS),
    durationSec: r.pick([60, 180, 300, 600, 1200, 1800]),
    character: chars[i % chars.length],
    seed: `DIV-${String(i).padStart(4, '0')}`,
  };
  plans.push(compose(s));
}
const ms = performance.now() - t0;

const hist = (f: (c: Composition) => string | string[]) => {
  const m = new Map<string, number>();
  for (const c of plans) for (const k of ([] as string[]).concat(f(c))) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const entropy = (h: [string, number][]) => {
  const tot = h.reduce((a, [, n]) => a + n, 0);
  const H = -h.reduce((a, [, n]) => a + (n / tot) * Math.log2(n / tot), 0);
  return h.length > 1 ? H / Math.log2(h.length) : 0;
};
const show = (name: string, h: [string, number][]) =>
  console.log(`${name.padEnd(22)} ${String(h.length).padStart(3)} distinct, evenness ${entropy(h).toFixed(2)} | ${h.slice(0, 8).map(([k, n]) => `${k}:${n}`).join('  ')}`);

console.log(`Composed ${N} plans in ${(ms / 1000).toFixed(1)} s (${(ms / N).toFixed(1)} ms each)\n`);
show('groove family', hist((c) => c.dna.grooveFamily));
show('meter', hist((c) => c.meter.label));
show('tempo band (10 BPM)', hist((c) => `${Math.floor(c.tempo / 10) * 10}`));
show('scale', hist((c) => c.key.scale));
show('harmonic strategy', hist((c) => c.dna.harmonic.strategy));
show('motif kind', hist((c) => c.dna.motif.kind));
show('repetition strategy', hist((c) => c.dna.repetition.strategy));
show('opening', hist((c) => c.dna.opening));
show('journey', hist((c) => c.dna.journey[0]));
show('ending', hist((c) => c.dna.ending));
show('primary ecosystem', hist((c) => c.dna.primaryEcosystem));
show('instrument families', hist((c) => c.instruments.map((x) => x.family)));
show('section count', hist((c) => String(c.sections.length)));
show('instrument count', hist((c) => String(c.instruments.length)));
show('transitions', hist((c) => c.sections.slice(1).map((s) => s.transitionIn)));
show('first chord kind', hist((c) => c.progressions[0].chords[0].chord.kind));

// Near-duplicate detection on a coarse signature.
const sig = (c: Composition) => [c.dna.grooveFamily, c.meter.label, Math.round(c.tempo / 8), c.key.scale, c.dna.harmonic.strategy, c.dna.motif.kind, c.dna.ending, c.instruments.map((x) => x.family).sort().join('+')].join('|');
const seen = new Map<string, string[]>();
for (const c of plans) { const k = sig(c); seen.set(k, [...(seen.get(k) ?? []), c.seed]); }
const dups = [...seen.values()].filter((v) => v.length > 1);
console.log(`\nnear-duplicate signatures: ${dups.length}${dups.length ? ' → ' + dups.map((d) => d.join(',')).join('; ') : ''}`);
// Pairwise distinctness of the opening primary-motif rhythm+contour.
const motifSig = (c: Composition) => { const m = c.motifs.find((x) => x.id === c.primaryMotifId)!; return `${m.kind}:${m.cycleSteps}:${m.notes.map((n) => `${n.step}/${n.deg}`).join(',')}`; };
const ms2 = new Set(plans.map(motifSig));
console.log(`distinct primary motifs: ${ms2.size}/${N}`);
const ev = plans.map((c) => c.events.length / c.timing.durationSec);
console.log(`note density (events/s): min ${Math.min(...ev).toFixed(1)}, median ${ev.sort((a, b) => a - b)[Math.floor(N / 2)].toFixed(1)}, max ${Math.max(...ev).toFixed(1)}`);
