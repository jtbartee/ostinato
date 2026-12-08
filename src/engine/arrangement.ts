/**
 * Procedural arrangement.
 *
 * There is no arrangement template. A plan is assembled from independent parts:
 *  1. Section lengths: a seeded partition of the musical span into phrase-aligned
 *     sections; average section length grows with the requested duration, and an
 *     "extended passage" may be weighted heavily.
 *  2. Material sequence: a stochastic grammar (stay & develop / introduce new
 *     material / return to earlier material), shaped by the DNA's journey shapes.
 *     Sections may carry a nested sub-form (aaba, abab…) over their phrase units.
 *  3. Twelve trajectories (energy, rhythmic density, harmonic complexity,
 *     instrument count, motif prominence, atmosphere, width, depth, brightness,
 *     tension, dynamics, variation), each built from its own seeded shape with its
 *     own correlation to energy, so they evolve independently.
 *  4. Opening behaviour and ending strategy override the edges.
 *  5. Instrument activity chosen per section by role-specific desire scores,
 *     hysteresis, per-instrument personality and the count trajectory.
 *  6. Motif assignment per section from the motif memory (original, variant, reprise).
 */
import type { Rng, SeedStreams } from './rng.ts';
import type {
  EndingStrategy, InstrumentSpec, JourneyShape, MusicalDNA, Progression, Section, SectionInstrument, SectionKind,
  TrajectoryValues, TransitionKind,
} from './types.ts';
import { MotifLibrary, type MotifContext } from './motif.ts';

export interface PlanInput {
  dna: MusicalDNA;
  durationSec: number;
  barSec: number;
  musicBars: number;
  progressions: Progression[];
  instruments: InstrumentSpec[];
  library: MotifLibrary;
  motifCtx: MotifContext;
  counterMotifId: string | null;
}

export interface SectionPlan extends Section {
  subform: string;
  /** Progression id for each phrase unit in the sub-form. */
  unitProgressions: string[];
  unitBars: number;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const tri = (x: number) => { const f = x - Math.floor(x); return 1 - Math.abs(2 * f - 1); };

type ShapeFn = (x: number) => number;

function shapeFor(name: JourneyShape | 'rise' | 'fall' | 'flat' | 'valley', r: Rng): ShapeFn {
  const p = r.range(0.45, 0.75);
  switch (name) {
    case 'arc': return (x) => clamp01(1 - ((x - p) * (x - p)) / (p > 0.5 ? p * p : (1 - p) * (1 - p)));
    case 'multiPeak': { const n = r.int(2, 3); return (x) => 0.2 + 0.8 * smooth(tri(x * n + 0.5)); }
    case 'plateau': { const a = r.range(0.12, 0.25), b = r.range(0.75, 0.9); return (x) => smooth(x / a) * (1 - smooth((x - b) / (1 - b))) * 0.85 + 0.1; }
    case 'descent': case 'fall': return (x) => 1 - smooth(x * r.range(0.9, 1.1));
    case 'ascent': case 'rise': return (x) => smooth(x * r.range(0.9, 1.2));
    case 'wave': { const n = r.range(1.2, 2.4); return (x) => 0.5 + 0.45 * (smooth(tri(x * n)) * 2 - 1); }
    case 'terraced': { const k = r.int(3, 5); return (x) => Math.floor(clamp01(x) * k) / (k - 1); }
    case 'alternating': return (x) => smooth(tri(x * 4));
    case 'through': return (x) => clamp01(0.3 + 0.5 * x + 0.2 * smooth(tri(x * 2.5)));
    case 'valley': return (x) => clamp01(((x - p) * (x - p)) * 4);
    case 'flat': default: { const v = r.range(0.35, 0.7); return () => v; }
  }
}

function valueNoise(r: Rng, n: number, amp: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(r.bi() * amp);
  return out;
}

export function planArrangement(input: PlanInput, streams: SeedStreams): SectionPlan[] {
  const { dna, musicBars, progressions, instruments, library } = input;
  const r = streams.get('arrangement', 'plan');
  const P0 = progressions[0];

  // ── 1. Section lengths ────────────────────────────────────────────────
  let unit = P0.totalBars >= 2 && P0.totalBars <= 8 ? P0.totalBars : 4;
  if (input.durationSec < 150 && unit > 4) unit = unit / 2 === Math.floor(unit / 2) ? unit / 2 : unit;
  const avgSectionSec = (20 + 35 * clamp01((input.durationSec - 60) / 900)) * r.range(0.8, 1.25);
  let nSections = Math.max(2, Math.round((musicBars * input.barSec) / avgSectionSec));
  while (unit > 2 && nSections * unit > musicBars) unit = Math.max(2, Math.floor(unit / 2));
  const unitsTotal = Math.max(1, Math.floor(musicBars / unit));
  nSections = Math.max(1, Math.min(nSections, unitsTotal));
  const weights: number[] = [];
  for (let i = 0; i < nSections; i++) weights.push(r.range(0.55, 1.45));
  if (r.chance(0.45) && nSections >= 4) weights[r.int(1, nSections - 2)] *= r.range(1.8, 2.6); // extended central passage
  if (dna.journey.includes('plateau')) weights[Math.floor(nSections / 2)] *= 1.6;
  const wsum = weights.reduce((a, b) => a + b, 0);
  // Largest-remainder allocation of phrase units (every section gets at least one unit).
  const units = weights.map(() => 1);
  const spare = unitsTotal - nSections;
  const ideal = weights.map((w) => (w / wsum) * spare);
  const floorU = ideal.map((x) => Math.floor(x));
  floorU.forEach((f, i) => (units[i] += f));
  let left = spare - floorU.reduce((a, b) => a + b, 0);
  const order = ideal.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k++, left--) units[order[k % order.length][1]]++;
  const lens = units.map((u) => u * unit);
  lens[nSections - 1] += musicBars - unitsTotal * unit; // remainder bars belong to the ending
  // Sparse openings (a single voice) should not outstay their welcome: ~25 s at most.
  if (['sparseMotif', 'bassFirst', 'rhythmFirst', 'droneFirst'].includes(dna.opening) && nSections >= 2) {
    const maxOpen = Math.max(unit, Math.round(25 / input.barSec / unit) * unit);
    if (lens[0] > maxOpen) { lens[1] += lens[0] - maxOpen; lens[0] = maxOpen; }
  }

  // ── 2. Material sequence ──────────────────────────────────────────────
  const nMaterials = Math.min(4, 2 + (input.durationSec > 240 ? 1 : 0) + (dna.harmonic.complexity > 0.6 && input.durationSec > 420 ? 1 : 0));
  const letters = ['A', 'B', 'C', 'D'].slice(0, nMaterials);
  const through = dna.journey.includes('through');
  const alternating = dna.journey.includes('alternating');
  const plateau = dna.journey.includes('plateau');
  const materials: string[] = ['A'];
  const lastSeen = new Map<string, number>([['A', 0]]);
  for (let i = 1; i < nSections; i++) {
    const prev = materials[i - 1];
    const x = i / Math.max(1, nSections - 1);
    const unused = letters.filter((l) => !lastSeen.has(l));
    const run = (() => { let k = 0; for (let j = i - 1; j >= 0 && materials[j] === prev; j--) k++; return k; })();
    const opts: Array<readonly [string, number]> = [];
    opts.push([prev, run >= 3 ? 0.05 : plateau ? 2.2 : through ? 0.6 : 1.2]);
    if (unused.length) opts.push([unused[0], (through ? 2.5 : 1.4) * (x > 0.15 ? 1 : 0.4)]);
    for (const l of lastSeen.keys()) {
      if (l === prev) continue;
      const gap = i - (lastSeen.get(l) ?? 0);
      if (gap >= 2) opts.push([l, (through ? 0.3 : l === 'A' ? 1.6 : 0.9) * (alternating ? 1.8 : 1) * (x > 0.5 ? 1.4 : 1)]);
      else if (alternating) opts.push([l, 1.5]);
    }
    const m = r.weighted(opts);
    materials.push(m);
    lastSeen.set(m, i);
  }
  const ending = dna.ending;
  if (['motifReturn', 'harmonicResolution', 'decayingPhrase'].includes(ending) && nSections >= 3) materials[nSections - 1] = 'A';

  // Progression per material.
  const prog = (id: string) => progressions.find((p) => p.id === id);
  const matProg: Record<string, string> = { A: 'P0', B: 'P1', C: prog('P2') ? 'P2' : 'P1', D: r.chance(0.5) ? 'P0' : 'P1' };

  // ── 3. Trajectories ───────────────────────────────────────────────────
  const tr = streams.get('arrangement', 'trajectories');
  const energyShape = shapeFor(dna.journey[0], tr);
  const energy2 = dna.journey[1] ? shapeFor(dna.journey[1], tr) : null;
  const pool: Array<JourneyShape | 'rise' | 'fall' | 'flat' | 'valley'> = ['arc', 'wave', 'rise', 'fall', 'flat', 'valley', 'terraced', 'multiPeak', 'plateau'];
  const own = () => shapeFor(tr.pick(pool), tr);
  const corr = () => tr.range(-0.3, 0.9);
  const spec = {
    rhythm: { s: own(), c: corr() }, harmony: { s: own(), c: tr.range(-0.5, 0.5) }, count: { s: own(), c: tr.range(0.3, 0.9) },
    motif: { s: own(), c: tr.range(-0.4, 0.4) }, atmosphere: { s: own(), c: tr.range(-0.8, 0.2) }, width: { s: own(), c: tr.range(-0.2, 0.6) },
    depth: { s: own(), c: tr.range(-0.6, 0.3) }, bright: { s: own(), c: tr.range(-0.2, 0.7) }, tension: { s: own(), c: tr.range(0, 0.6) },
  };
  const noise = valueNoise(tr, nSections, 0.08);
  const starts: number[] = [];
  { let b = 0; for (const l of lens) { starts.push(b); b += l; } }
  const values: TrajectoryValues[] = lens.map((l, i) => {
    const x = (starts[i] + l / 2) / musicBars;
    let e = energyShape(x);
    if (energy2) e = e * 0.6 + energy2(x) * 0.4;
    e = clamp01(e * 0.85 + 0.1 + noise[i]);
    const mix = (k: keyof typeof spec) => {
      const { s, c } = spec[k];
      const v = s(x);
      return clamp01(c >= 0 ? v * (1 - c) + e * c : v * (1 + c) + (1 - e) * -c);
    };
    return {
      energy: e, rhythm: mix('rhythm'), harmony: mix('harmony'), count: mix('count'), motif: clamp01(0.35 + mix('motif') * 0.65),
      atmosphere: mix('atmosphere'), width: mix('width'), depth: mix('depth'), bright: mix('bright'), tension: mix('tension'),
      dynamics: clamp01(0.5 + (e - 0.5) * (0.6 + dna.dynamicRange)), variation: clamp01(x * 0.8 + tr.range(0, 0.25)),
    };
  });
  // Global rhythmic character: beatless pieces stay low, others never fully vanish unless designed.
  for (const v of values) {
    if (dna.grooveFamily === 'beatless') v.rhythm *= 0.35;
    v.rhythm = clamp01(v.rhythm * 0.75 + dna.rhythmicDensity * 0.35);
    v.atmosphere = clamp01(v.atmosphere * 0.7 + dna.atmosphericDensity * 0.4);
  }
  // Material personality: B is either more atmospheric or more rhythmic than A, decided once.
  const bRhythmic = tr.chance(0.5);
  materials.forEach((m, i) => {
    const v = values[i];
    if (m === 'B') { if (bRhythmic) v.rhythm = clamp01(v.rhythm + 0.15); else { v.rhythm *= 0.6; v.atmosphere = clamp01(v.atmosphere + 0.2); } v.motif *= 0.85; }
    if (m === 'C') { v.harmony = clamp01(v.harmony + 0.2); v.variation = clamp01(v.variation + 0.2); }
    if (m === 'D') { v.rhythm *= 0.4; v.atmosphere = clamp01(v.atmosphere + 0.3); }
    if (m === 'A' && i > 0 && materials.slice(0, i).includes('A') && materials[i - 1] !== 'A') v.motif = clamp01(v.motif + 0.2); // return
  });

  // ── 4. Opening behaviour ──────────────────────────────────────────────
  const v0 = values[0];
  switch (dna.opening) {
    case 'emergence': Object.assign(v0, { energy: 0.15, count: 0.15, rhythm: Math.min(v0.rhythm, 0.2), dynamics: 0.3 }); break;
    case 'immediate': Object.assign(v0, { energy: Math.max(v0.energy, 0.6), rhythm: Math.max(v0.rhythm, 0.75), count: Math.max(v0.count, 0.55) }); break;
    case 'dense': Object.assign(v0, { energy: 0.85, count: 0.85, rhythm: Math.max(v0.rhythm, 0.6), dynamics: 0.75 }); break;
    case 'sparseMotif': Object.assign(v0, { motif: 1, count: 0.1, rhythm: 0.1, atmosphere: 0.2 }); break;
    case 'rhythmFirst': Object.assign(v0, { rhythm: 0.9, motif: 0.15, count: 0.25, harmony: 0.2 }); break;
    case 'droneFirst': Object.assign(v0, { atmosphere: 1, rhythm: 0, motif: 0.2, count: 0.25 }); break;
    case 'bassFirst': Object.assign(v0, { count: 0.2, motif: 0.25, rhythm: Math.min(v0.rhythm, 0.5) }); break;
  }

  // ── 5. Ending shaping ─────────────────────────────────────────────────
  const vl = values[nSections - 1];
  const endShape: Partial<Record<EndingStrategy, Partial<TrajectoryValues>>> = {
    dissolution: { count: Math.min(vl.count, 0.5), energy: Math.min(vl.energy, 0.35) },
    rhythmicReduction: { rhythm: Math.max(vl.rhythm, 0.6) },
    motifReturn: { motif: 1, count: Math.min(vl.count, 0.5) },
    harmonicResolution: { harmony: Math.max(vl.harmony, 0.6) },
    sustainedChord: { atmosphere: Math.max(vl.atmosphere, 0.6), rhythm: Math.min(vl.rhythm, 0.4) },
    texturalDisappearance: { atmosphere: 1, motif: 0.2, rhythm: 0.1 },
    finalAccent: { energy: Math.max(vl.energy, 0.6) },
    atmospheric: { atmosphere: 1, rhythm: 0, motif: 0.4 },
    decayingPhrase: { motif: 1, count: 0.25, rhythm: Math.min(vl.rhythm, 0.3) },
    openEnded: {},
    preparedFade: {},
  };
  Object.assign(vl, endShape[ending] ?? {});

  // ── 6. Instrument activity ────────────────────────────────────────────
  const act = streams.get('arrangement', 'activity');
  const personality = instruments.map(() => act.range(-0.12, 0.12));
  const sudden = act.chance(0.3);
  const hasCarrierMotif = instruments[0].role === 'motif' || instruments[0].role === 'chordGesture' || instruments[0].role === 'bass';
  let prevActive = new Set<number>();
  const sections: SectionPlan[] = [];
  const motifState = streams.get('development', 'sections');
  let currentA = library.primary;
  const materialMotif = new Map<string, string>();
  const ctx = input.motifCtx;
  const strat = dna.variationStrategy;

  const peakIdx = nSections > 1 ? values.reduce((b, v, i) => (i > 0 && v.energy > values[b].energy ? i : b), nSections > 1 ? 1 : 0) : 0;
  for (let i = 0; i < nSections; i++) {
    const v = values[i];
    const m = materials[i];
    const isFirst = i === 0;
    const isLast = i === nSections - 1;
    const desire = instruments.map((inst, k) => {
      let d: number;
      switch (inst.role) {
        case 'motif': d = k === 0 ? 0.35 + v.motif * 0.8 : 0.2 + v.motif * 0.5; break;
        case 'bass': d = k === 0 ? 0.5 + v.motif * 0.6 : 0.3 + v.energy * 0.5 + v.rhythm * 0.3; break;
        case 'chordGesture': d = k === 0 ? 0.35 + v.motif * 0.8 : v.energy * 0.6 + v.rhythm * 0.3 - 0.05; break;
        case 'rhythmAnchor': d = v.rhythm < 0.3 ? -1 : v.rhythm * 1.2 - 0.1; break;
        case 'rhythmSecondary': d = v.rhythm < 0.45 ? -1 : v.rhythm * 1.1 - 0.35 + v.energy * 0.2; break;
        case 'accent': d = 0.2 + v.rhythm * 0.3 + v.atmosphere * 0.1; break;
        case 'harmony': d = 0.35 + v.harmony * 0.4 + v.atmosphere * 0.2; break;
        case 'counter': d = v.energy * 0.5 + v.variation * 0.4 + (m !== 'A' ? 0.2 : 0) - 0.15; break;
        case 'response': d = v.motif * 0.6 + v.energy * 0.2; break;
        case 'texture': d = v.atmosphere * 0.9 + (1 - v.rhythm) * 0.2 - 0.2; break;
        case 'atmosphere': d = v.atmosphere * 1.1 - 0.15; break;
      }
      d += personality[k] + act.bi() * 0.08;
      if (prevActive.has(k)) d += sudden ? 0.06 : 0.22;
      return d;
    });
    // Ensemble size from the count trajectory, with floors so every piece (even a
    // one-minute one) reveals its core ensemble: ≥3 voices after the opening, and the
    // highest-energy section presents at least 60 % of the orchestration.
    let n = Math.max(1, Math.round(1 + v.count * (instruments.length - 1)));
    if (!isFirst) n = Math.max(n, Math.min(instruments.length, isLast && (ending === 'dissolution' || ending === 'decayingPhrase') ? 2 : 3));
    if (i === peakIdx) n = Math.max(n, Math.ceil(instruments.length * 0.6));
    const ranked = desire.map((d, k) => [d, k] as const).filter(([d]) => d > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const active = new Set<number>(ranked.slice(0, n).map(([, k]) => k));
    // Musts.
    if (hasCarrierMotif && v.motif > 0.6 && desire[0] > 0) active.add(0);
    if (isFirst) {
      if (dna.opening === 'sparseMotif') { active.clear(); active.add(0); }
      if (dna.opening === 'rhythmFirst') { active.clear(); instruments.forEach((x, k) => { if (x.role === 'rhythmAnchor' || x.role === 'bass') active.add(k); }); }
      if (dna.opening === 'droneFirst') { active.clear(); instruments.forEach((x, k) => { if (x.role === 'atmosphere' || x.role === 'harmony' || x.role === 'texture') active.add(k); }); }
      if (dna.opening === 'bassFirst') { active.clear(); instruments.forEach((x, k) => { if (x.role === 'bass') active.add(k); }); }
      if (active.size === 0) active.add(0);
    }
    if (isLast) {
      if (ending === 'motifReturn' || ending === 'decayingPhrase') active.add(0);
      if (ending === 'texturalDisappearance') {
        const tex = instruments.map((x, k) => [x, k] as const).filter(([x]) => x.role === 'texture' || x.role === 'atmosphere' || x.role === 'harmony');
        if (tex.length) { active.clear(); tex.forEach(([, k]) => active.add(k)); }
      }
      if (ending === 'rhythmicReduction') instruments.forEach((x, k) => { if (x.role === 'rhythmAnchor') active.add(k); });
      if (ending === 'sustainedChord' || ending === 'harmonicResolution') instruments.forEach((x, k) => { if (x.role === 'harmony') active.add(k); });
    }
    if (active.size === 0) active.add(0);

    // Motif for this section.
    let motifId = library.primary.id;
    const prevMat = i > 0 ? materials[i - 1] : null;
    if (m === 'A') {
      const firstA = materials.indexOf('A') === i;
      if (!firstA && prevMat === 'A' && motifState.chance(dna.repetition.variation + dna.repetition.surprise + 0.15)) {
        const nv = library.develop(currentA, strat, motifState.int(1, 2), motifState, ctx);
        if (nv) currentA = nv;
      } else if (!firstA && prevMat !== 'A' && motifState.chance(dna.repetition.familiarity)) {
        currentA = motifState.chance(0.7) ? library.primary : currentA; // return to the original idea
      }
      motifId = currentA.id;
      if (isLast && (ending === 'motifReturn' || ending === 'decayingPhrase')) motifId = library.primary.id;
    } else {
      if (!materialMotif.has(m)) {
        const ops = m === 'C' ? ['fragment', 'augment', 'transpose', 'octave', ...strat] : [...strat, 'transpose', 'displace'];
        const nv = library.develop(library.primary, ops, motifState.int(2, 3), motifState, ctx, 0.35);
        materialMotif.set(m, nv ? nv.id : library.primary.id);
      } else if (prevMat === m && motifState.chance(0.5)) {
        const base = library.get(materialMotif.get(m)!)!;
        const nv = library.develop(base, strat, 1, motifState, ctx, 0.35);
        if (nv) materialMotif.set(m, nv.id);
      }
      motifId = materialMotif.get(m)!;
    }

    const bars = lens[i];
    const secInst: SectionInstrument[] = [];
    for (const k of Array.from(active).sort((a, b) => a - b)) {
      const inst = instruments[k];
      let enterBar = 0;
      let exitBar = bars;
      const entering = !prevActive.has(k);
      // Staggered entrances inside long sections, not always at the boundary.
      if (entering && !isFirst && bars >= 8 && act.chance(0.3) && k !== 0) enterBar = act.pick([bars / 4, bars / 2]);
      if (isFirst && entering && bars >= 8 && dna.opening === 'emergence' && k !== 0 && act.chance(0.6)) enterBar = act.pick([bars / 4, bars / 2, (3 * bars) / 4]);
      enterBar = Math.floor(enterBar);
      if (isLast && ending === 'dissolution' && active.size > 1) {
        const order = act.range(0.25, 0.95);
        if (k !== 0 || act.chance(0.5)) exitBar = Math.max(enterBar + 1, Math.round(bars * order));
      }
      if (isLast && ending === 'rhythmicReduction' && inst.group !== 'percussion') exitBar = Math.max(enterBar + 1, Math.round(bars * act.range(0.4, 0.7)));
      if (isLast && ending === 'texturalDisappearance' && inst.role !== 'texture' && inst.role !== 'atmosphere') exitBar = Math.max(enterBar + 1, Math.round(bars * 0.5));
      const dyn = (v.dynamics - 0.5) * (2 + dna.dynamicRange * 5);
      const prominence = k === 0 ? (v.motif - 0.6) * 4 : inst.role === 'texture' || inst.role === 'atmosphere' ? (v.atmosphere - 0.5) * 4 : 0;
      const density = inst.group === 'percussion'
        ? clamp01(inst.role === 'rhythmAnchor' ? 0.4 + v.rhythm * 0.7 : 0.2 + v.rhythm * 0.9)
        : clamp01(0.55 + v.energy * 0.35 + v.motif * 0.2 - (k === 0 ? 0 : 0.1));
      const si: SectionInstrument = { inst: k, levelDb: Math.round((dyn + prominence) * 10) / 10, enterBar, exitBar, density: Math.round(density * 100) / 100 };
      if (k === 0 || inst.role === 'response') si.motifId = motifId;
      if (inst.role === 'counter' && input.counterMotifId) si.motifId = input.counterMotifId;
      secInst.push(si);
    }

    // Nested sub-form over phrase units.
    const nUnits = Math.max(1, Math.floor(bars / unit));
    const mainProg = matProg[m];
    const altProg = m === 'A' ? (r.chance(0.5) ? 'P1' : prog('P2') ? 'P2' : 'P1') : 'P0';
    let subform = 'a'.repeat(nUnits);
    if (nUnits >= 4 && r.chance(0.35)) subform = r.pick(['aaba', 'abab', 'aabb', 'abac']).padEnd(nUnits, 'a').slice(0, nUnits);
    else if (nUnits >= 2 && r.chance(0.15)) subform = 'a'.repeat(nUnits - 1) + 'b';
    const unitProgressions = subform.split('').map((c) => (c === 'a' ? mainProg : c === 'b' ? altProg : 'P0'));
    if (isLast && ending === 'harmonicResolution') unitProgressions[unitProgressions.length - 1] = 'PR';
    if (isLast && ending === 'sustainedChord') unitProgressions[unitProgressions.length - 1] = 'PR';

    // Transition into this section.
    let transitionIn: TransitionKind = 'seamless';
    if (!isFirst) {
      const tw = { ...dna.transitionWeights };
      const percPrev = sections[i - 1].instruments.some((x) => instruments[x.inst].group === 'percussion');
      if (!percPrev) tw.fill = 0;
      if (lens[i - 1] < 4) { tw.dropout = 0; tw.swell = 0; }
      if (Math.abs(values[i].energy - values[i - 1].energy) > 0.3) { tw.breath = (tw.breath ?? 0) + 1; tw.dropout = (tw.dropout ?? 0) + 0.8; }
      transitionIn = r.weightedRecord<TransitionKind>(tw as Partial<Record<TransitionKind, number>>);
    }

    sections.push({
      index: i,
      label: '',
      material: m,
      kind: 'development',
      startBar: starts[i],
      bars,
      progressionId: mainProg,
      values: roundValues(v),
      instruments: secInst,
      transitionIn,
      subform,
      unitProgressions,
      unitBars: unit,
    });
    prevActive = active;
  }

  // Labels & kinds.
  const seen = new Map<string, number>();
  const marks = ['', '′', '″', '‴'];
  const sup = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  sections.forEach((s, i) => {
    const c = seen.get(s.material) ?? 0;
    seen.set(s.material, c + 1);
    s.label = s.material + (c < 4 ? marks[c] : String(c).split('').map((d) => sup[Number(d)]).join(''));
    s.kind = sectionKind(s, i, sections, materials);
  });
  return sections;
}

function roundValues(v: TrajectoryValues): TrajectoryValues {
  const o = { ...v };
  for (const k of Object.keys(o) as (keyof TrajectoryValues)[]) o[k] = Math.round(o[k] * 1000) / 1000;
  return o;
}

function sectionKind(s: SectionPlan, i: number, all: SectionPlan[], materials: string[]): SectionKind {
  const n = all.length;
  if (i === 0) return 'opening';
  if (i === n - 1) return 'coda';
  const v = s.values;
  const maxE = Math.max(...all.map((x) => x.values.energy));
  if (v.rhythm < 0.25 && v.atmosphere > 0.55) return 'atmospheric';
  if (v.energy >= maxE - 0.02 && v.energy > 0.55) return 'peak';
  if (s.material === 'A' && materials.slice(0, i).includes('A') && materials[i - 1] !== 'A') return 'return';
  if (!materials.slice(0, i).includes(s.material)) return 'contrast';
  if (i >= n - 3 && v.energy < all[i - 1].values.energy - 0.1) return 'dissolve';
  if (s.bars >= 24 && Math.abs(v.energy - all[i - 1].values.energy) < 0.12) return 'plateau';
  if (i === 1) return 'establish';
  return 'development';
}
