/**
 * Rhythm and groove.
 *
 * One pulse governs everything (tempo × meter). Instruments interpret it through
 * their own cycle lengths (polymeter), subdivisions, syncopation and microtiming,
 * but every cycle is counted in the same sixteenth-step grid, so phase relations
 * stay musical. Groove families are *generators* with seeded parameters, not
 * fixed patterns; relationships (kick ↔ bass, secondary voices avoiding primary
 * accents, response hits in melodic gaps) are explicit.
 */
import type { Rng } from './rng.ts';
import type { DrumPieceType, GrooveFamily, Meter } from './types.ts';

export interface Hit { step: number; vel: number }
export interface PiecePattern {
  piece: number;
  type: DrumPieceType;
  cycle: number;
  hits: Hit[];
  /** Anchor pieces keep strict timing; others receive more microtiming. */
  anchor: boolean;
  /** Relative importance for density thinning (0..1). */
  importance: number;
}
export interface GroovePlan {
  family: GrooveFamily;
  patterns: PiecePattern[];
  /** A mutated variant used by development sections. */
  variant: PiecePattern[];
  /** Kick steps in one bar, for the bass to reinforce or anticipate. */
  kickSteps: number[];
}

/** Metric weight of every sixteenth step in the bar (1 = downbeat). */
export function metricWeights(meter: Meter): number[] {
  const w: number[] = new Array(meter.stepsPerBar).fill(0.2);
  let pos = 0;
  meter.groups.forEach((g, gi) => {
    for (let i = 0; i < g; i++) {
      const s = pos + i;
      if (i === 0) w[s] = gi === 0 ? 1 : 0.75;
      else if (g === 6) w[s] = i % 2 === 0 ? 0.45 : 0.2;
      else w[s] = i === 2 ? 0.5 : 0.22;
    }
    pos += g;
  });
  if (meter.label === '4/4') w[8] = 0.85;
  return w;
}

/** Euclidean rhythm E(k, n) rotated by r: k onsets spread as evenly as possible over n steps. */
export function euclid(k: number, n: number, r = 0): boolean[] {
  const out: boolean[] = new Array(n).fill(false);
  if (k <= 0) return out;
  for (let i = 0; i < n; i++) out[((i + r) % n + n) % n] = (i * k) % n < k;
  return out;
}

function hits(steps: number[], vel: number | ((s: number) => number)): Hit[] {
  return steps.map((s) => ({ step: s, vel: typeof vel === 'number' ? vel : vel(s) }));
}

function uniqSorted(a: number[]): number[] {
  return Array.from(new Set(a)).sort((x, y) => x - y);
}

/**
 * Build the groove for a kit. `pieces` lists the kit's piece types in index order.
 */
export function generateGroove(family: GrooveFamily, meter: Meter, density: number, pieces: DrumPieceType[], rng: Rng): GroovePlan {
  const S = meter.stepsPerBar;
  const W = metricWeights(meter);
  const beats: number[] = [];
  { let p = 0; for (const g of meter.groups) { beats.push(p); p += g; } }
  const half = meter.label === '4/4' ? 8 : beats[Math.floor(beats.length / 2)];
  const find = (...types: DrumPieceType[]) => pieces.findIndex((t) => types.includes(t));
  const kick = find('kick');
  const back = find('snare', 'rim');
  const hat = find('hat', 'shaker', 'brush');
  const percs = pieces.map((t, i) => [t, i] as const).filter(([t]) => ['wood', 'tom', 'object', 'click', 'tick'].includes(t)).map(([, i]) => i);
  const pats: PiecePattern[] = [];
  const add = (piece: number, h: Hit[], anchor: boolean, importance: number, cycle = S) => {
    if (piece < 0 || h.length === 0) return;
    pats.push({ piece, type: pieces[piece], cycle, hits: h.sort((a, b) => a.step - b.step), anchor, importance });
  };
  const accentVel = (base: number, spread: number) => (s: number) => base + spread * W[s % S];

  switch (family) {
    case 'motorik': {
      const k = [0, half];
      if (rng.chance(0.35)) k.push(...beats);
      if (rng.chance(0.5)) k.push(half + 2);
      if (rng.chance(0.2)) k.push(6);
      add(kick, hits(uniqSorted(k), accentVel(0.6, 0.3)), true, 1);
      const bb = rng.chance(0.15) ? [12 % S] : [4 % S, 12 % S];
      const bh = hits(bb, 0.62);
      if (rng.chance(0.35)) bh.push({ step: rng.pick([7, 14, 15]) % S, vel: 0.22 });
      add(back, bh, true, 0.8);
      const sixteenths = rng.chance(0.35);
      const hs: Hit[] = [];
      for (let s = 0; s < S; s += sixteenths ? 1 : 2) {
        const off = s % 4 === 2;
        hs.push({ step: s, vel: s % 2 === 1 ? 0.22 : off ? 0.55 : 0.38 });
      }
      add(hat, hs, false, 0.6);
      if (percs.length && rng.chance(0.5)) add(percs[0], hits([rng.pick([3, 11, 13]) % S, rng.pick([6, 14]) % S], 0.4), false, 0.3);
      break;
    }
    case 'dub': {
      const oneDrop = rng.chance(0.45);
      const k = oneDrop ? [half] : rng.chance(0.2) ? beats.slice() : [0, rng.pick([half + 2, 7, half])].map((x) => x % S);
      add(kick, hits(uniqSorted(k), 0.85), true, 1);
      add(back, hits(oneDrop ? [half] : [4 % S, 12 % S], 0.55), true, 0.8);
      const hs: Hit[] = [];
      const offOnly = rng.chance(0.5);
      for (let s = 0; s < S; s += 2) {
        if (offOnly && s % 4 === 0) continue;
        if (rng.chance(0.25)) continue;
        hs.push({ step: s, vel: s % 4 === 2 ? 0.45 : 0.28 });
      }
      add(hat, hs, false, 0.5);
      if (percs.length) add(percs[0], hits([S - 2, S - 1].filter(() => rng.chance(0.6)), 0.35), false, 0.25);
      break;
    }
    case 'downtempo': {
      const k = [0];
      const synco = [3, 6, 7, 10, 11].filter((s) => s < S);
      k.push(rng.pick(synco));
      if (rng.chance(0.5)) k.push(rng.pick(synco));
      if (rng.chance(0.3)) k.push(half);
      add(kick, hits(uniqSorted(k), (s) => (s === 0 ? 0.85 : 0.62)), true, 1);
      const halfTime = rng.chance(0.5);
      const bh = hits(halfTime ? [half] : [4 % S, 12 % S], 0.6);
      for (const g of [2, 7, 9, 13, 15]) if (g < S && rng.chance(0.18)) bh.push({ step: g, vel: 0.18 });
      add(back, bh, true, 0.8);
      const hs: Hit[] = [];
      for (let s = 0; s < S; s++) {
        const v = s % 4 === 0 ? 0.42 : s % 2 === 0 ? 0.5 : 0.24;
        if (s % 2 === 1 && rng.chance(0.25)) continue;
        hs.push({ step: s, vel: v });
      }
      add(hat, hs, false, 0.55);
      percs.slice(0, 2).forEach((p, i) => {
        const pool = Array.from({ length: S }, (_, s) => s).filter((s) => !k.includes(s) && W[s] < 0.6);
        const n = 2 + rng.int(0, 1);
        const ph: Hit[] = [];
        for (let j = 0; j < n; j++) ph.push({ step: rng.pick(pool), vel: 0.4 + rng.next() * 0.2 });
        add(p, ph.filter((h, idx, arr) => arr.findIndex((x) => x.step === h.step) === idx), false, 0.35 - i * 0.1);
      });
      break;
    }
    case 'microsound': {
      if (kick >= 0 && rng.chance(0.5)) add(kick, hits([0], 0.5), true, 0.7);
      const cycles = [S, 12, 7, 9, 5, 10, 6].filter((c) => c >= 5);
      const voices = [hat, back, ...percs].filter((x) => x >= 0).slice(0, 4);
      const taken = new Set<number>();
      voices.forEach((p, i) => {
        const n = i === 0 ? S : rng.pick(cycles);
        const k = Math.max(2, Math.round(n * rng.range(0.22, 0.55) * (0.6 + density * 0.6)));
        const e = euclid(Math.min(k, n - 1), n, rng.int(0, n - 1));
        const h: Hit[] = [];
        e.forEach((on, s) => {
          if (!on) return;
          if (i > 0 && n === S && taken.has(s)) return; // interlock: avoid stacking on the same step
          h.push({ step: s, vel: s === 0 ? 0.6 : 0.32 + rng.next() * 0.22 });
          if (n === S) taken.add(s);
        });
        add(p, h, i === 0, 0.7 - i * 0.12, n);
      });
      break;
    }
    case 'broken': {
      const k = [0];
      const pool = [3, 6, 7, 10, 11, 13].filter((s) => s < S);
      const nk = rng.int(1, 3);
      for (let i = 0; i < nk; i++) k.push(rng.pick(pool));
      add(kick, hits(uniqSorted(k), (s) => (s === 0 ? 0.85 : 0.6 + rng.next() * 0.15)), true, 1);
      const sn = rng.chance(0.6) ? [4, 12] : rng.pick([[4, 11], [4, 13], [5, 12]]);
      const bh = hits(sn.filter((s) => s < S), 0.6);
      for (let s = 1; s < S; s += 2) if (rng.chance(0.12)) bh.push({ step: s, vel: 0.17 });
      add(back, bh, true, 0.8);
      const hs: Hit[] = [];
      const gapBeat = rng.int(0, beats.length - 1);
      for (let s = 0; s < S; s++) {
        if (s >= beats[gapBeat] && s < beats[gapBeat] + 4) continue;
        if (rng.chance(0.35)) continue;
        hs.push({ step: s, vel: s % 2 === 0 ? 0.42 : 0.22 });
      }
      add(hat, hs, false, 0.5);
      if (percs.length) add(percs[0], hits([rng.pick(pool), rng.pick(pool)].filter((v, i, a) => a.indexOf(v) === i), 0.4), false, 0.3);
      break;
    }
    case 'minimalPulse': {
      const voice = back >= 0 ? back : hat >= 0 ? hat : kick >= 0 ? kick : percs[0] ?? -1;
      const step = rng.pick([2, 4]);
      const accentEvery = rng.pick([3, 4, 5]);
      const h: Hit[] = [];
      let n = 0;
      for (let s = 0; s < S; s += step) { h.push({ step: s, vel: n % accentEvery === 0 ? 0.6 : 0.3 }); n++; }
      add(voice, h, true, 0.9);
      if (kick >= 0 && kick !== voice && rng.chance(0.5)) add(kick, hits([0], 0.55), true, 0.7);
      if (hat >= 0 && hat !== voice && rng.chance(0.4)) {
        add(hat, Array.from({ length: S }, (_, s) => ({ step: s, vel: s % 2 ? 0.14 : 0.22 })), false, 0.4);
      }
      break;
    }
    case 'beatless': {
      const p = percs[0] ?? hat;
      if (p >= 0 && rng.chance(0.5)) add(p, hits([0], 0.3), false, 0.3, S * 2);
      break;
    }
    case 'interlocking': {
      if (kick >= 0) add(kick, hits(rng.chance(0.5) ? [0, half] : [0], 0.6), true, 0.8);
      const voices = [...percs, hat, back].filter((x) => x >= 0).slice(0, 4);
      const taken = new Set<number>();
      const cycles = [S, 12, 6, S, 10].filter((c) => c >= 5);
      voices.forEach((p, i) => {
        const n = i < 2 ? S : rng.pick(cycles);
        const k = Math.max(2, Math.round(n * rng.range(0.2, 0.45)));
        const e = euclid(k, n, rng.int(0, n - 1));
        const h: Hit[] = [];
        e.forEach((on, s) => {
          if (!on) return;
          if (n === S && taken.has(s)) return;
          h.push({ step: s, vel: 0.35 + rng.next() * 0.25 });
          if (n === S) taken.add(s);
        });
        add(p, h, i === 0, 0.7 - i * 0.12, n);
      });
      break;
    }
  }

  // Variant: mutate a couple of hits on non-anchor voices (development sections).
  const variant = pats.map((p) => {
    const q: PiecePattern = { ...p, hits: p.hits.map((h) => ({ ...h })) };
    if (p.anchor || q.hits.length < 2) return q;
    const n = rng.int(1, 2);
    for (let i = 0; i < n; i++) {
      const j = rng.int(0, q.hits.length - 1);
      const ns = (q.hits[j].step + rng.pick([1, -1, 2])) % q.cycle;
      const step = ns < 0 ? ns + q.cycle : ns;
      if (!q.hits.some((h) => h.step === step)) q.hits[j].step = step;
    }
    q.hits.sort((a, b) => a.step - b.step);
    return q;
  });
  const kp = pats.find((p) => p.piece === kick);
  return { family, patterns: pats, variant, kickSteps: kp ? kp.hits.map((h) => h.step).filter((s) => s < S) : [] };
}

/**
 * Density-aware thinning: keep hits in order of (metric weight × importance),
 * dropping the least important first. density 1 = everything.
 */
export function thinHits(p: PiecePattern, density: number, W: number[]): Hit[] {
  if (density >= 0.999) return p.hits;
  const keep = Math.max(p.anchor ? 1 : 0, Math.round(p.hits.length * density));
  const ranked = p.hits
    .map((h) => ({ h, score: (W[h.step % W.length] ?? 0.2) * 0.7 + h.vel * 0.3 }))
    .sort((a, b) => b.score - a.score || a.h.step - b.h.step)
    .slice(0, keep)
    .map((x) => x.h);
  return ranked.sort((a, b) => a.step - b.step);
}

/**
 * Correlated humanisation. Timing deviations follow a smooth seeded value-noise
 * curve (not independent per-note jitter) scaled by role: anchors stay within a
 * millisecond or two, ornaments breathe more. All arithmetic, deterministic.
 */
export class Humanizer {
  private table: Float64Array;
  private velTable: Float64Array;
  constructor(rng: Rng) {
    this.table = new Float64Array(512);
    this.velTable = new Float64Array(512);
    for (let i = 0; i < 512; i++) { this.table[i] = rng.bi(); this.velTable[i] = rng.bi(); }
  }
  private noise(t: Float64Array, x: number): number {
    const i = Math.floor(x);
    const f = x - i;
    const a = t[((i % 512) + 512) % 512];
    const b = t[(((i + 1) % 512) + 512) % 512];
    const s = f * f * (3 - 2 * f);
    return a + (b - a) * s;
  }
  /** Timing offset (ms) for an event at a global step position. */
  offsetMs(globalStep: number, feelMs: number, jitterMs: number, anchor: boolean, lane: number): number {
    const slow = this.noise(this.table, globalStep / 6 + lane * 37.1);
    const fast = this.noise(this.table, globalStep * 0.73 + lane * 91.3 + 200);
    const j = anchor ? Math.min(jitterMs, 1.5) : jitterMs;
    return feelMs + j * (slow * 0.7 + fast * 0.3);
  }
  velocity(base: number, globalStep: number, amount: number, lane: number): number {
    const v = base * (1 + amount * this.noise(this.velTable, globalStep / 4 + lane * 13.7));
    return v < 0.02 ? 0.02 : v > 1 ? 1 : v;
  }
}
