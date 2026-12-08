/**
 * Motif generation, transformation and memory.
 *
 * A motif is a short cycle of notes defined by contour, intervals (in scale
 * degrees), rhythm, accent and silence. Transformations operate on degrees, so
 * they are closed over the scale (no accidental chromaticism). Every derived
 * variant records its lineage and its similarity to the primary motif; variants
 * that drift too far from the original are discarded so the identity stays
 * recognisable.
 */
import type { Rng } from './rng.ts';
import type { Meter, Motif, MotifKind, MotifNote, MusicalDNA } from './types.ts';
import { metricWeights } from './rhythm.ts';

type Shape = 'arch' | 'descent' | 'ascentTurn' | 'wave' | 'valley' | 'hover';

function contourTargets(n: number, shape: Shape, amp: number): number[] {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? 0 : i / (n - 1);
    let y: number;
    switch (shape) {
      case 'arch': y = 1 - (2 * x - 1.2) * (2 * x - 1.2) / 1.44; break;
      case 'descent': y = 1 - x; break;
      case 'ascentTurn': y = x < 0.75 ? x / 0.75 : 1 - (x - 0.75) * 1.6; break;
      case 'wave': y = i % 2 === 0 ? 0.25 + x * 0.4 : 0.6 + x * 0.3; break;
      case 'valley': y = (2 * x - 1) * (2 * x - 1); break;
      case 'hover': y = i % 3 === 1 ? 0.5 : 0.25; break;
    }
    t.push(Math.round(y * amp));
  }
  return t;
}

/** Turn target heights into a mostly-stepwise degree line with gap-fill after leaps. */
function realiseContour(targets: number[], rng: Rng, leapProb: number, start: number): number[] {
  const out = [start + targets[0]];
  let lastLeap = 0;
  for (let i = 1; i < targets.length; i++) {
    const want = start + targets[i] - out[i - 1];
    let iv: number;
    if (lastLeap !== 0) {
      iv = -Math.sign(lastLeap) * (rng.chance(0.7) ? 1 : 2); // gap-fill
      lastLeap = 0;
    } else if (Math.abs(want) >= 3 && rng.chance(leapProb)) {
      iv = Math.sign(want) * Math.min(4, Math.abs(want));
      lastLeap = iv;
    } else {
      iv = want === 0 ? (rng.chance(0.35) ? rng.pick([1, -1]) : 0) : Math.sign(want) * Math.min(2, Math.abs(want));
    }
    out.push(out[i - 1] + iv);
  }
  return out;
}

function chooseOnsets(cycle: number, n: number, W: number[], rng: Rng, syncopation: number, minGap: number, endRest: number): number[] {
  const onsets = [0];
  const avail: number[] = [];
  for (let s = minGap; s <= cycle - endRest - 1; s++) avail.push(s);
  while (onsets.length < n && avail.length) {
    const weights = avail.map((s) => {
      const w = W[s % W.length];
      const syn = w < 0.3 ? syncopation : 1 - syncopation * 0.5;
      const near = onsets.some((o) => Math.abs(o - s) < minGap) ? 0 : 1;
      return [s, (0.15 + w) * syn * near] as const;
    });
    if (weights.every(([, w]) => w <= 0)) break;
    const s = rng.weighted(weights);
    onsets.push(s);
    avail.splice(avail.indexOf(s), 1);
  }
  return onsets.sort((a, b) => a - b);
}

function durations(onsets: number[], cycle: number, articulation: number, lastLong: boolean): number[] {
  return onsets.map((o, i) => {
    const next = i + 1 < onsets.length ? onsets[i + 1] : cycle;
    const room = next - o;
    const d = i === onsets.length - 1 && lastLong ? room * 0.9 : room * articulation;
    return Math.max(0.5, Math.round(d * 4) / 4);
  });
}

function accents(onsets: number[], W: number[], rng: Rng): number[] {
  return onsets.map((o, i) => {
    const w = W[o % W.length];
    const v = 0.55 + w * 0.3 + (i === 0 ? 0.1 : 0) + rng.bi() * 0.05;
    return Math.min(1, Math.max(0.3, Math.round(v * 100) / 100));
  });
}

export interface MotifContext {
  meter: Meter;
  scaleSize: number;
  tempo: number;
}

export function generatePrimaryMotif(dna: MusicalDNA, ctx: MotifContext, rng: Rng): Motif {
  const kind = dna.motif.kind;
  const cycle = dna.motif.cycleSteps;
  const W = metricWeights(ctx.meter);
  const n7 = ctx.scaleSize;
  const syncop = dna.grooveFamily === 'broken' || dna.grooveFamily === 'dub' ? 0.65 : dna.grooveFamily === 'motorik' ? 0.25 : 0.45;
  let notes: MotifNote[] = [];
  let pitchMode: Motif['pitchMode'] = 'scale';
  const shape = rng.pick<Shape>(['arch', 'descent', 'ascentTurn', 'wave', 'valley', 'hover']);
  const stableStarts = [0, 2, 4].map((d) => Math.round((d * n7) / 7));

  switch (kind) {
    case 'cell': {
      const n = rng.weighted([[2, 2], [3, 3]] as const);
      const gap = cycle >= 8 ? 2 : 1;
      const on = chooseOnsets(cycle, n, W, rng, syncop, gap, 1);
      const start = rng.pick(stableStarts);
      const degs = [start];
      for (let i = 1; i < on.length; i++) degs.push(degs[i - 1] + rng.weighted([[-1, 3], [1, 2], [-2, 2], [2, 1.5], [-3, 0.6], [3, 0.6]] as const));
      const du = durations(on, cycle, rng.pick([0.5, 0.75, 0.95]), true);
      const ve = accents(on, W, rng);
      notes = on.map((s, i) => ({ step: s, dur: du[i], deg: degs[i], vel: ve[i] }));
      break;
    }
    case 'phrase':
    case 'callResponse':
    case 'syncopated': {
      const n = kind === 'syncopated' ? rng.int(3, 5) : Math.min(8, Math.max(4, Math.round(cycle / rng.pick([3, 4, 4, 5]))));
      const on = kind === 'syncopated'
        ? chooseOnsets(cycle, n, W.map((w) => 1 - w), rng, 0.85, 2, 2)
        : chooseOnsets(cycle, n, W, rng, syncop, cycle > 16 ? 2 : 1, Math.max(2, Math.round(cycle / 8)));
      const amp = rng.int(2, Math.min(6, n7));
      const degs = realiseContour(contourTargets(on.length, shape, amp), rng, 0.3, rng.pick(stableStarts) - (shape === 'descent' ? 0 : 1));
      // Cadence: end on a stable degree (or deliberately open).
      const last = degs.length - 1;
      if (rng.chance(dna.harmonic.cadential)) {
        const stable = [0, 2, 4, 7].map((d) => Math.round((d * n7) / 7));
        let best = degs[last];
        let bd = 99;
        for (const s of stable) for (const o of [-n7, 0, n7]) { const c = s + o; const d = Math.abs(c - degs[last]); if (d < bd) { bd = d; best = c; } }
        degs[last] = best;
      }
      const du = durations(on, cycle, rng.pick([0.6, 0.8, 0.95]), true);
      const ve = accents(on, W, rng);
      notes = on.map((s, i) => ({ step: s, dur: du[i], deg: degs[i], vel: ve[i] }));
      if (kind === 'callResponse') {
        // Response half: same rhythm, contour answered (transposed and resolved).
        const half = Math.floor(cycle / 2);
        const call = notes.filter((x) => x.step < half);
        if (call.length >= 2) {
          const shift = rng.pick([-2, -1, 1, 2]);
          const resp = call.map((x, i) => ({ ...x, step: x.step + half, deg: x.deg + (i === call.length - 1 ? 0 : shift), vel: x.vel * 0.9 }));
          notes = [...call, ...resp];
        }
      }
      break;
    }
    case 'arpeggio': {
      pitchMode = 'chord';
      const stepLen = ctx.tempo > 112 ? 2 : rng.weighted([[1, 1], [2, 3]] as const);
      const len = Math.max(3, Math.floor(cycle / stepLen));
      const pattern = rng.pick([
        [0, 1, 2, 3], [0, 2, 1, 3], [0, 1, 2, 1], [0, 2, 1, 2], [0, 2, 0, 3, 0, 1], [3, 2, 1, 0], [0, 1, 3, 2], [0, 2, 4, 2],
      ]);
      const art = rng.pick([0.45, 0.7, 0.9]);
      for (let i = 0; i < len; i++) {
        const s = i * stepLen;
        if (i > 0 && W[s % W.length] < 0.3 && rng.chance(0.12)) continue; // breathing gaps
        notes.push({ step: s, dur: Math.max(0.5, stepLen * art), deg: pattern[i % pattern.length], vel: 0.5 + 0.3 * W[s % W.length] });
      }
      break;
    }
    case 'bassFigure': {
      pitchMode = 'root';
      const n = rng.int(3, 6);
      const on = chooseOnsets(cycle, n, W, rng, syncop, 1, 1);
      const vocab = [0, 0, 1, 2, -1, 3, 4];
      notes = on.map((s, i) => ({
        step: s, dur: 0, deg: i === 0 ? 0 : rng.pick(vocab), vel: i === 0 ? 0.95 : 0.7 + 0.25 * W[s % W.length],
      }));
      const du = durations(on, cycle, rng.pick([0.5, 0.8, 0.95]), false);
      notes.forEach((x, i) => (x.dur = du[i]));
      break;
    }
    case 'chordGesture': {
      pitchMode = 'chord';
      const offbeat = dna.grooveFamily === 'dub' || rng.chance(0.3);
      const on = offbeat
        ? Array.from({ length: ctx.meter.stepsPerBar }, (_, s) => s).filter((s) => s % 4 === 2).filter((s) => s < cycle)
        : chooseOnsets(cycle, rng.int(2, 4), W, rng, syncop, 2, 1);
      const shifts = [0, 0, 1, 0, -1];
      notes = on.map((s, i) => ({ step: s, dur: offbeat ? 1 : 2, deg: shifts[i % shifts.length], vel: 0.65 + 0.2 * W[s % W.length] }));
      break;
    }
    case 'textural': {
      const n = rng.int(2, 3);
      const on = chooseOnsets(cycle, n, W, rng, 0.2, Math.max(4, Math.floor(cycle / 4)), Math.floor(cycle / 4));
      const start = rng.pick(stableStarts);
      const degs = [start];
      for (let i = 1; i < on.length; i++) degs.push(degs[i - 1] + rng.pick([2, 3, 4, -1, -2]));
      const du = durations(on, cycle, 1, true);
      notes = on.map((s, i) => ({ step: s, dur: du[i], deg: degs[i], vel: 0.55 + rng.next() * 0.2 }));
      break;
    }
  }
  return { id: 'M0', parent: null, kind, pitchMode, cycleSteps: cycle, notes, lineage: [], similarity: 1 };
}

// ── Similarity ──────────────────────────────────────────────────────────────

function contourOf(m: Motif): number[] {
  const out: number[] = [];
  for (let i = 1; i < m.notes.length; i++) out.push(Math.sign(m.notes[i].deg - m.notes[i - 1].deg));
  return out;
}
function lcs(a: number[], b: number[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  }
  return dp[a.length][b.length];
}

/** Transposition-invariant motif similarity in [0, 1] (contour, intervals, rhythm, relative pitch set). */
export function motifSimilarity(a: Motif, b: Motif): number {
  if (a.notes.length === 0 || b.notes.length === 0) return 0;
  const ca = contourOf(a), cb = contourOf(b);
  const contour = ca.length === 0 && cb.length === 0 ? 1 : lcs(ca, cb) / Math.max(1, Math.max(ca.length, cb.length));
  const hist = (m: Motif) => {
    const h = new Map<number, number>();
    for (let i = 1; i < m.notes.length; i++) { const iv = m.notes[i].deg - m.notes[i - 1].deg; h.set(iv, (h.get(iv) ?? 0) + 1); }
    return h;
  };
  const ha = hist(a), hb = hist(b);
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of ha) { dot += v * (hb.get(k) ?? 0); na += v * v; }
  for (const v of hb.values()) nb += v * v;
  const intervals = na === 0 && nb === 0 ? 1 : na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
  const grid = (m: Motif) => new Set(m.notes.map((n) => Math.round((n.step / m.cycleSteps) * 32)));
  const ga = grid(a), gb = grid(b);
  let inter = 0;
  for (const x of ga) if (gb.has(x) || gb.has(x - 1) || gb.has(x + 1)) inter++;
  const rhythm = inter / (ga.size + gb.size - inter || 1);
  const rel = (m: Motif) => new Set(m.notes.map((n) => n.deg - m.notes[0].deg));
  const ra = rel(a), rb = rel(b);
  let pi = 0;
  for (const x of ra) if (rb.has(x)) pi++;
  const pitch = pi / (ra.size + rb.size - pi || 1);
  return Math.max(0, Math.min(1, 0.3 * contour + 0.2 * intervals + 0.35 * rhythm + 0.15 * pitch));
}

// ── Transformations ─────────────────────────────────────────────────────────

type Op = (m: Motif, rng: Rng, ctx: MotifContext) => Motif | null;

function clone(m: Motif, op: string): Motif {
  return { ...m, notes: m.notes.map((n) => ({ ...n })), lineage: [...m.lineage, op], parent: m.id };
}
function sortNotes(m: Motif): Motif {
  m.notes.sort((a, b) => a.step - b.step);
  // Clip durations so notes never overlap the next onset (monophonic lines).
  for (let i = 0; i < m.notes.length; i++) {
    const next = i + 1 < m.notes.length ? m.notes[i + 1].step : m.cycleSteps + m.notes[0].step;
    m.notes[i].dur = Math.max(0.25, Math.min(m.notes[i].dur, next - m.notes[i].step));
  }
  return m;
}

export const TRANSFORMS: Record<string, Op> = {
  displace(m, rng) {
    const k = rng.pick([1, 2, 4, -2]);
    const o = clone(m, `displace(${k})`);
    o.notes.forEach((n) => (n.step = (((n.step + k) % o.cycleSteps) + o.cycleSteps) % o.cycleSteps));
    return sortNotes(o);
  },
  transpose(m, rng) {
    const k = rng.pick([1, -1, 2, -2, 3]);
    const o = clone(m, `transpose(${k})`);
    o.notes.forEach((n) => (n.deg += k));
    return o;
  },
  octave(m, rng, ctx) {
    if (m.pitchMode !== 'scale' || m.notes.length < 2) return null;
    const o = clone(m, 'octave');
    const i = rng.int(1, o.notes.length - 1);
    o.notes[i].deg += rng.chance(0.5) ? ctx.scaleSize : -ctx.scaleSize;
    return o;
  },
  augment(m) {
    if (m.cycleSteps * 2 > 64) return null;
    const o = clone(m, 'augment');
    o.cycleSteps *= 2;
    o.notes.forEach((n) => { n.step *= 2; n.dur *= 2; });
    return o;
  },
  diminish(m) {
    if (m.cycleSteps % 2 !== 0 || m.notes.some((n) => n.step % 2 !== 0) || m.cycleSteps < 8) return null;
    const o = clone(m, 'diminish');
    o.cycleSteps /= 2;
    o.notes.forEach((n) => { n.step /= 2; n.dur = Math.max(0.5, n.dur / 2); });
    return o;
  },
  fragment(m, rng) {
    if (m.notes.length < 3) return null;
    const k = rng.int(2, m.notes.length - 1);
    const o = clone(m, `fragment(${k})`);
    o.notes = rng.chance(0.65) ? o.notes.slice(0, k) : o.notes.slice(o.notes.length - k);
    const first = o.notes[0].step;
    o.notes.forEach((n) => (n.step -= first));
    return sortNotes(o);
  },
  ornament(m, rng) {
    const longs = m.notes.map((n, i) => [n, i] as const).filter(([n]) => n.dur >= 2 && n.step >= 1);
    if (!longs.length || m.pitchMode === 'root') return null;
    const [n] = rng.pick(longs);
    const o = clone(m, 'ornament');
    const prevEnd = Math.max(0, ...o.notes.filter((x) => x.step < n.step).map((x) => x.step + x.dur));
    if (n.step - 1 < prevEnd - 0.01) return null;
    o.notes.push({ step: n.step - 1, dur: 0.75, deg: n.deg + rng.pick([1, -1]), vel: n.vel * 0.7 });
    return sortNotes(o);
  },
  substitute(m, rng) {
    if (m.notes.length < 2) return null;
    const o = clone(m, 'substitute');
    const i = rng.int(1, o.notes.length - 1);
    o.notes[i].deg += rng.pick([1, -1, 2, -2]);
    return o;
  },
  extend(m, rng) {
    if (m.cycleSteps * 2 > 64 || m.notes.length < 2) return null;
    const o = clone(m, 'extend');
    const shift = rng.pick([1, -1, 2, -2]);
    const tail = m.notes.map((n) => ({ ...n, step: n.step + m.cycleSteps, deg: n.deg + shift }));
    // Answer phrase: drop the last note to leave breath before the loop restarts.
    if (tail.length > 2 && rng.chance(0.5)) tail.pop();
    o.notes.push(...tail);
    o.cycleSteps *= 2;
    return sortNotes(o);
  },
  contract(m, rng) {
    if (m.notes.length < 4) return null;
    const o = clone(m, 'contract');
    const i = rng.int(1, o.notes.length - 2);
    o.notes[i - 1].dur += o.notes[i].dur;
    o.notes.splice(i, 1);
    return sortNotes(o);
  },
  contour(m, rng) {
    if (m.notes.length < 3) return null;
    const o = clone(m, 'contour');
    const i = rng.int(1, o.notes.length - 1);
    const prev = o.notes[i - 1].deg;
    o.notes[i].deg = prev - (o.notes[i].deg - prev);
    return o;
  },
  invert(m) {
    if (m.notes.length < 2) return null;
    const o = clone(m, 'invert');
    const axis = o.notes[0].deg;
    o.notes.forEach((n) => (n.deg = 2 * axis - n.deg));
    return o;
  },
  articulate(m, rng) {
    const o = clone(m, 'articulate');
    const f = rng.pick([0.45, 0.6, 1.4]);
    o.notes.forEach((n) => (n.dur = n.dur * f));
    return sortNotes(o);
  },
  thin(m, rng) {
    if (m.notes.length < 3) return null;
    const o = clone(m, 'thin');
    const W = (n: MotifNote) => n.vel + (n.step === 0 ? 1 : 0) + rng.next() * 0.1;
    const keep = o.notes.slice().sort((a, b) => W(b) - W(a)).slice(0, Math.max(2, o.notes.length - rng.int(1, 2)));
    o.notes = o.notes.filter((n) => keep.includes(n));
    return o;
  },
  accent(m, rng) {
    const o = clone(m, 'accent');
    const k = rng.int(1, Math.max(1, o.notes.length - 1));
    const vels = o.notes.map((n) => n.vel);
    o.notes.forEach((n, i) => (n.vel = vels[(i + k) % vels.length]));
    return o;
  },
};

/** Memory of every motif and variant produced, with lineage. */
export class MotifLibrary {
  readonly motifs: Motif[] = [];
  private counter = 1;
  readonly primary: Motif;
  constructor(primary: Motif) { this.primary = primary; this.motifs.push(primary); }
  get(id: string): Motif | undefined { return this.motifs.find((m) => m.id === id); }
  add(m: Motif): Motif {
    m.id = `M${this.counter++}`;
    m.similarity = motifSimilarity(this.primary, m);
    this.motifs.push(m);
    return m;
  }
  /**
   * Derive a recognisable variant from `base` using preferred operations.
   * Rejects candidates whose similarity to the primary falls below `minSim`.
   */
  develop(base: Motif, ops: string[], nOps: number, rng: Rng, ctx: MotifContext, minSim = 0.42): Motif | null {
    for (let attempt = 0; attempt < 8; attempt++) {
      let cur: Motif | null = base;
      for (let i = 0; i < nOps && cur; i++) {
        const name = rng.pick(ops);
        const op = TRANSFORMS[name];
        const next: Motif | null = op ? op(cur, rng, ctx) : null;
        if (next && next.notes.length > 0) cur = next;
      }
      if (!cur || cur === base || cur.notes.length === 0) continue;
      const sim = motifSimilarity(this.primary, cur);
      if (sim >= minSim && !this.motifs.some((m) => sameMotif(m, cur!))) return this.add(cur);
    }
    return null;
  }
}

export function sameMotif(a: Motif, b: Motif): boolean {
  return a.cycleSteps === b.cycleSteps && a.notes.length === b.notes.length &&
    a.notes.every((n, i) => n.step === b.notes[i].step && n.deg === b.notes[i].deg && n.dur === b.notes[i].dur);
}

export function motifKindLabel(k: MotifKind): string {
  return {
    cell: 'microloop cell', phrase: 'melodic phrase', arpeggio: 'interlocking arpeggio', syncopated: 'syncopated fragment',
    bassFigure: 'bass ostinato', chordGesture: 'repeated chord gesture', textural: 'textural gesture', callResponse: 'call and response',
  }[k];
}
