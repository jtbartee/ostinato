/**
 * Realisation: turns the arrangement plan into concrete note events and
 * automation, role by role, in dependency order:
 *   chord timeline → primary motif → bass → counter/response → harmony →
 *   percussion → textures (derived from what has already been written) →
 *   transitions → ending → automation.
 * Later layers read earlier ones: voicings avoid the motif's pitch classes, bass
 * reinforces or anticipates the kick, percussion answers gaps in the melody,
 * textures echo the motif.
 */
import type { Rng, SeedStreams } from './rng.ts';
import type {
  AutomationLane, InstrumentSpec, Motif, MusicalDNA, NoteEvent, Progression, SectionInstrument,
} from './types.ts';
import type { SectionPlan } from './arrangement.ts';
import { chordAt, type HarmonyContext } from './harmony.ts';
import type { MotifLibrary } from './motif.ts';
import { relationToChord, type Chord } from './theory/chords.ts';
import type { Scale } from './theory/scales.ts';
import { mod } from './theory/pitch.ts';
import { chooseVoicing } from './theory/voicing.ts';
import { Humanizer, metricWeights, thinHits, euclid, type GroovePlan } from './rhythm.ts';
import { FAMILIES } from './families.ts';
import { STEP_TICKS } from './version.ts';

export interface ChordSpan { start: number; end: number; chord: Chord; section: number }

export interface RealizeInput {
  dna: MusicalDNA;
  instruments: InstrumentSpec[];
  sections: SectionPlan[];
  progressions: Progression[];
  library: MotifLibrary;
  mel: Scale;
  harm: HarmonyContext;
  grooves: (GroovePlan | null)[];
  streams: SeedStreams;
  musicEndTick: number;
}

export interface RealizeOutput { events: NoteEvent[]; automation: AutomationLane[]; spans: ChordSpan[] }

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

export function realize(input: RealizeInput): RealizeOutput {
  return new Realizer(input).run();
}

class Realizer {
  readonly i: RealizeInput;
  readonly spb: number;
  readonly barTicks: number;
  readonly W: number[];
  readonly hum: Humanizer;
  readonly spans: ChordSpan[] = [];
  events: NoteEvent[] = [];
  readonly progs: Map<string, Progression>;
  readonly swingT: number;
  readonly sixEight: boolean;

  constructor(input: RealizeInput) {
    this.i = input;
    this.spb = input.dna.meter.stepsPerBar;
    this.barTicks = this.spb * STEP_TICKS;
    this.W = metricWeights(input.dna.meter);
    this.hum = new Humanizer(input.streams.get('humanize', 'curve'));
    this.progs = new Map(input.progressions.map((p) => [p.id, p]));
    this.swingT = Math.round(input.dna.swing * STEP_TICKS);
    this.sixEight = input.dna.meter.label === '6/8';
  }

  run(): RealizeOutput {
    this.buildSpans();
    const insts = this.i.instruments;
    const order = insts.map((x, k) => k).sort((a, b) => this.rank(insts[a]) - this.rank(insts[b]) || a - b);
    for (const k of order) this.realizeInstrument(k);
    this.applyTransitions();
    this.applyEnding();
    this.events = this.events
      .filter((e) => e.tick >= 0 && e.tick < this.i.musicEndTick && e.dur > 0)
      .map((e) => ({ ...e, dur: Math.min(e.dur, this.i.musicEndTick - e.tick) }))
      .sort((a, b) => a.tick - b.tick || a.inst - b.inst || a.pitch - b.pitch);
    return { events: this.events, automation: this.automation(), spans: this.spans };
  }

  private rank(x: InstrumentSpec): number {
    if (x.index === 0) return 0;
    return ({ bass: 1, counter: 2, response: 2, motif: 2, harmony: 3, chordGesture: 3, rhythmAnchor: 4, rhythmSecondary: 5, accent: 5, texture: 6, atmosphere: 6 } as const)[x.role];
  }

  // ── Chord timeline ──────────────────────────────────────────────────────
  private buildSpans(): void {
    const { sections, harm, streams } = this.i;
    // Progression clocks continue across consecutive sections sharing a progression
    // (so long progressions are heard in full) and restart when material returns.
    let carry = 0;
    for (const s of sections) {
      const prevS = s.index > 0 ? sections[s.index - 1] : null;
      const offset = prevS && prevS.progressionId === s.progressionId ? carry : 0;
      const delta = s.values.harmony > 0.7 ? 1 : s.values.harmony < 0.28 ? -1 : 0;
      const rng = streams.get('harmony', `colour:${s.index}`);
      const cache = new Map<string, Chord>();
      for (let h = 0; h < s.bars * 2; h++) {
        const bar = h / 2;
        const u = Math.min(s.unitProgressions.length - 1, Math.floor(bar / s.unitBars));
        const pid = bar >= s.unitProgressions.length * s.unitBars ? s.progressionId : s.unitProgressions[u];
        const p = this.progs.get(pid) ?? this.progs.get('P0')!;
        let at;
        if (pid === 'PR') {
          // Resolution aligned to the end: brief approach chord, then the tonic to the close.
          const unitStart = u * s.unitBars;
          const approachLen = Math.min(p.chords[0].bars, Math.floor((s.bars - unitStart) / 2));
          const idx = bar - unitStart < approachLen ? 0 : p.chords.length - 1;
          at = { slot: p.chords[idx], index: idx, barInChord: 0 };
        } else {
          at = chordAt(p, pid === s.progressionId ? bar + offset : bar - u * s.unitBars);
        }
        const key = `${pid}:${at.index}`;
        let chord = cache.get(key);
        if (!chord) { chord = delta === 0 || pid === 'PR' ? at.slot.chord : harm.recolour(at.slot.chord, delta, rng); cache.set(key, chord); }
        const tick = Math.round((s.startBar + bar) * this.barTicks);
        const end = Math.round((s.startBar + bar + 0.5) * this.barTicks);
        const last = this.spans[this.spans.length - 1];
        if (last && last.chord === chord && last.end === tick) last.end = end;
        else this.spans.push({ start: tick, end, chord, section: s.index });
      }
      carry = offset + s.bars;
    }
  }

  chordAtTick(t: number): ChordSpan {
    let lo = 0, hi = this.spans.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.spans[mid].start <= t) lo = mid; else hi = mid - 1;
    }
    return this.spans[lo];
  }

  // ── Helpers ─────────────────────────────────────────────────────────────
  private window(s: SectionPlan, si: SectionInstrument): [number, number] {
    const start = s.startBar * this.barTicks;
    return [start + si.enterBar * this.barTicks, start + si.exitBar * this.barTicks];
  }
  private swing(globalStep: number): number {
    if (this.sixEight || this.swingT === 0) return 0;
    return mod(globalStep, 2) === 1 ? this.swingT : 0;
  }
  private push(inst: InstrumentSpec, tick: number, durTicks: number, pitch: number, vel: number, anchor = false, glide?: number): void {
    const gs = tick / STEP_TICKS;
    const off = this.hum.offsetMs(gs, inst.humanize.feelMs, inst.humanize.jitterMs, anchor, inst.index);
    const v = this.hum.velocity(vel, gs, inst.humanize.velJitter, inst.index);
    const e: NoteEvent = { inst: inst.index, tick: Math.round(tick), dur: Math.max(1, Math.round(durTicks)), pitch, vel: Math.round(v * 1000) / 1000, offsetMs: Math.round(off * 100) / 100 };
    if (glide) e.glide = glide;
    this.events.push(e);
  }
  private energyVel(s: SectionPlan): number { return 0.82 + s.values.energy * 0.22; }

  /** Degree offset that centres a motif in an instrument's register. */
  private anchor(m: Motif, inst: InstrumentSpec): number {
    const centre = (inst.register[0] + inst.register[1]) / 2 - 2;
    const mean = m.notes.reduce((a, n) => a + n.deg, 0) / Math.max(1, m.notes.length);
    return this.i.mel.nearestDegree(centre) - Math.round(mean);
  }
  private inRegister(midi: number, inst: InstrumentSpec): number {
    let m = midi;
    while (m < inst.register[0]) m += 12;
    while (m > inst.register[1]) m -= 12;
    return m;
  }
  /** Keep a melodic degree compatible with the chord: avoid notes move by step to a chord tone or tension. */
  private fitDegree(deg: number, chord: Chord, strong: boolean, long: boolean): number {
    const mel = this.i.mel;
    const rel = relationToChord(mod(mel.degreeToMidi(deg), 12), chord);
    if (!((rel === 'avoid' && (strong || long)) || (rel === 'foreign' && strong && long))) return deg;
    for (const d of [1, -1, 2, -2]) {
      const r = relationToChord(mod(mel.degreeToMidi(deg + d), 12), chord);
      if (r === 'chord' || r === 'tension') return deg + d;
    }
    return deg;
  }
  private chordTones(chord: Chord, base: number): number[] {
    const pcs = Array.from(new Set(chord.tones.map((t) => t.pc)));
    return pcs.map((pc) => base + mod(pc - base, 12)).sort((a, b) => a - b);
  }
  private bassRoot(chord: Chord): number {
    return 31 + mod(chord.bassPc - 7, 12);
  }
  private sectionOf(k: number): Array<[SectionPlan, SectionInstrument]> {
    const out: Array<[SectionPlan, SectionInstrument]> = [];
    for (const s of this.i.sections) {
      const si = s.instruments.find((x) => x.inst === k);
      if (si) out.push([s, si]);
    }
    return out;
  }
  private rng(name: string, k: number): Rng { return this.i.streams.get('development', `${name}:${k}`); }

  // ── Dispatcher ──────────────────────────────────────────────────────────
  private realizeInstrument(k: number): void {
    const inst = this.i.instruments[k];
    switch (inst.role) {
      case 'motif': this.realizeMelodic(k, k === 0); break;
      case 'counter': this.realizeMelodic(k, false); break;
      case 'response': this.realizeResponse(k); break;
      case 'bass': k === 0 ? this.realizeBassFigure(k) : this.realizeBass(k); break;
      case 'harmony': this.realizeHarmony(k); break;
      case 'chordGesture': this.realizeGesture(k); break;
      case 'rhythmAnchor': case 'rhythmSecondary': case 'accent': this.realizePercussion(k); break;
      case 'texture': case 'atmosphere': this.realizeTexture(k); break;
    }
  }

  // ── Melodic lines (primary motif and counter-line) ──────────────────────
  private realizeMelodic(k: number, isCarrier: boolean): void {
    const inst = this.i.instruments[k];
    const lib = this.i.library;
    const phaseGlobal = this.i.dna.repetition.strategy === 'phase-shift';
    const responder = this.i.instruments.findIndex((x) => x.role === 'response');
    const mono = inst.poly <= 2;
    for (const [s, si] of this.sectionOf(k)) {
      const m = lib.get(si.motifId ?? lib.primary.id) ?? lib.primary;
      if (m.notes.length === 0) continue;
      const [w0, w1] = this.window(s, si);
      const A = this.anchor(m, inst);
      const cycle = m.cycleSteps * STEP_TICKS;
      const origin = phaseGlobal ? 0 : s.startBar * this.barTicks;
      const responseActive = isCarrier && responder >= 0 && s.instruments.some((x) => x.inst === responder) && m.kind === 'callResponse';
      // Density: keep the most salient notes, identically in every cycle (identity preserved).
      const keepN = Math.max(Math.min(2, m.notes.length), Math.round(m.notes.length * clamp(si.density * 1.15, 0.35, 1)));
      const ranked = m.notes.map((n, idx) => [n.vel + this.W[mod(n.step, this.spb)] * 0.6 + (idx === 0 ? 1 : 0), idx] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      const keep = new Set(ranked.slice(0, keepN).map(([, idx]) => idx));
      const ev = this.energyVel(s);
      let prevEnd = -1;
      for (let c = origin + Math.floor((w0 - origin) / cycle) * cycle; c < w1; c += cycle) {
        m.notes.forEach((n, idx) => {
          if (!keep.has(idx)) return;
          if (responseActive && n.step >= m.cycleSteps / 2) return;
          const gStep = Math.round(c / STEP_TICKS) + n.step;
          const t = c + n.step * STEP_TICKS + this.swing(gStep);
          if (t < w0 || t >= w1) return;
          const dur = Math.min(n.dur * STEP_TICKS, w1 - t);
          let midi: number;
          const chord = this.chordAtTick(t).chord;
          if (m.pitchMode === 'chord') {
            const tones = this.chordTones(chord, inst.register[0] + 3);
            const nn = tones.length;
            midi = tones[mod(n.deg, nn)] + 12 * Math.floor(n.deg / nn);
          } else {
            const strong = this.W[mod(gStep, this.spb)] >= 0.5;
            const deg = this.fitDegree(n.deg + A, chord, strong, n.dur >= 2);
            midi = this.i.mel.degreeToMidi(deg);
          }
          midi = this.inRegister(midi, inst);
          if (!isCarrier) midi = this.avoidClash(midi, t, dur);
          const glide = mono && inst.patch.glide && prevEnd >= t - STEP_TICKS / 2 ? inst.patch.glide : undefined;
          this.push(inst, t, dur, midi, n.vel * ev, false, glide);
          prevEnd = t + dur;
        });
      }
    }
  }

  /** Nudge a secondary line away from semitone/unison clashes with the primary motif. */
  private avoidClash(midi: number, t: number, dur: number): number {
    const carrier = this.events.filter((e) => e.inst === 0 && e.tick < t + dur && e.tick + e.dur > t);
    let m = midi;
    for (let tries = 0; tries < 3; tries++) {
      const clash = carrier.some((e) => { const d = mod(e.pitch - m, 12); return d === 1 || d === 11 || (d === 0 && Math.abs(e.pitch - m) < 12); });
      if (!clash) break;
      const deg = this.i.mel.nearestDegree(m);
      m = this.i.mel.degreeToMidi(deg - 1);
    }
    return m;
  }

  private realizeResponse(k: number): void {
    const inst = this.i.instruments[k];
    const lib = this.i.library;
    for (const [s, si] of this.sectionOf(k)) {
      const m = lib.get(si.motifId ?? lib.primary.id) ?? lib.primary;
      const [w0, w1] = this.window(s, si);
      const A = this.anchor(m, inst);
      const cycle = m.cycleSteps * STEP_TICKS;
      let notes = m.notes;
      if (m.kind === 'callResponse') notes = m.notes.filter((n) => n.step >= m.cycleSteps / 2);
      else {
        // Answer in the motif's longest silence with a transposed tail fragment.
        const tail = m.notes.slice(-Math.min(3, m.notes.length));
        let gapStart = 0, gapLen = 0;
        for (let i = 0; i < m.notes.length; i++) {
          const end = m.notes[i].step + m.notes[i].dur;
          const next = i + 1 < m.notes.length ? m.notes[i + 1].step : m.cycleSteps + m.notes[0].step;
          if (next - end > gapLen) { gapLen = next - end; gapStart = end; }
        }
        if (gapLen < 2) continue;
        const t0 = tail[0].step;
        const span = Math.max(1, tail[tail.length - 1].step + tail[tail.length - 1].dur - t0);
        const scale = Math.min(1, (gapLen - 0.5) / span);
        notes = tail.map((n) => ({ ...n, step: Math.ceil(gapStart) + (n.step - t0) * scale, dur: Math.max(0.5, n.dur * scale), deg: n.deg + 2 }));
      }
      const origin = s.startBar * this.barTicks;
      for (let c = origin + Math.floor((w0 - origin) / cycle) * cycle; c < w1; c += cycle) {
        for (const n of notes) {
          const step = Math.round(n.step);
          const t = c + step * STEP_TICKS;
          if (t < w0 || t >= w1) continue;
          const chord = this.chordAtTick(t).chord;
          const deg = this.fitDegree(n.deg + A, chord, this.W[mod(step, this.spb)] >= 0.5, n.dur >= 2);
          const midi = this.avoidClash(this.inRegister(this.i.mel.degreeToMidi(deg), inst), t, n.dur * STEP_TICKS);
          this.push(inst, t, Math.min(n.dur * STEP_TICKS, w1 - t), midi, n.vel * 0.9 * this.energyVel(s));
        }
      }
    }
  }

  // ── Bass ────────────────────────────────────────────────────────────────
  private bassTone(tone: number, chord: Chord, root: number): number {
    const third = chord.tones.find((t) => t.role === 'third' || t.role === 'sus4' || t.role === 'sus2');
    const seventh = chord.tones.find((t) => t.role === 'seventh');
    switch (tone) {
      case 0: return root;
      case 1: return root + 7;
      case 2: return root + 12;
      case -1: return root - 5;
      case 3: return root + (third ? third.iv : 7);
      case 4: return root + (seventh ? seventh.iv : 12);
      default: return root;
    }
  }

  private approach(target: number): number {
    // Diatonic neighbour (in the melodic scale) one step below or above the target.
    const mel = this.i.mel;
    const below = mel.degreeToMidi(mel.degreeAtOrAbove(target) - 1);
    const above = mel.degreeToMidi(mel.degreeAtOrAbove(target + 1));
    return target - below <= 2 ? below : above - target <= 2 ? above : target + 7;
  }

  private realizeBassFigure(k: number): void {
    const inst = this.i.instruments[k];
    const lib = this.i.library;
    for (const [s, si] of this.sectionOf(k)) {
      const m = lib.get(si.motifId ?? lib.primary.id) ?? lib.primary;
      const [w0, w1] = this.window(s, si);
      const cycle = m.cycleSteps * STEP_TICKS;
      const origin = this.i.dna.repetition.strategy === 'phase-shift' ? 0 : s.startBar * this.barTicks;
      const ev = this.energyVel(s);
      for (let c = origin + Math.floor((w0 - origin) / cycle) * cycle; c < w1; c += cycle) {
        for (const n of m.notes) {
          const gStep = Math.round(c / STEP_TICKS) + n.step;
          const t = c + n.step * STEP_TICKS + this.swing(gStep);
          if (t < w0 || t >= w1) continue;
          const span = this.chordAtTick(t);
          const root = this.bassRoot(span.chord);
          let tone = n.deg;
          // Transformations may push the figure's degree outside its vocabulary: fold back.
          if (tone > 4) tone = mod(tone, 5);
          if (tone < -1) tone = -1;
          let midi = this.bassTone(tone, span.chord, root);
          const nextSpan = span.end - t <= 2 * STEP_TICKS && span.end < w1 ? this.chordAtTick(span.end) : null;
          if (nextSpan && nextSpan.chord !== span.chord && tone !== 0) midi = this.approach(this.bassRoot(nextSpan.chord));
          this.push(inst, t, Math.min(n.dur * STEP_TICKS, w1 - t), clamp(midi, 26, 60), n.vel * ev, n.step === 0);
        }
      }
    }
  }

  private realizeBass(k: number): void {
    const inst = this.i.instruments[k];
    const dna = this.i.dna;
    const r = this.i.streams.get('bass', 'template');
    const S = this.spb;
    const kick = this.i.grooves.find((g) => g && g.kickSteps.length)?.kickSteps ?? [0];
    type BNote = { step: number; dur: number; tone: number; vel: number };
    let style: 'driving' | 'dubline' | 'syncopated' | 'pulse' | 'pedal' | 'figure';
    switch (dna.grooveFamily) {
      case 'motorik': style = 'driving'; break;
      case 'dub': style = 'dubline'; break;
      case 'downtempo': case 'broken': style = 'syncopated'; break;
      case 'minimalPulse': style = r.chance(0.5) ? 'pulse' : 'syncopated'; break;
      case 'beatless': style = 'pedal'; break;
      default: style = r.chance(0.5) ? 'figure' : 'pulse';
    }
    if (inst.family === 'undercurrent') style = 'pedal';
    const tmpl: BNote[] = [];
    switch (style) {
      case 'driving': {
        const pat = [0, 0, 0, 0, 0, 0, 0, 0].map((x, i) => (i === 0 ? 0 : r.weighted([[0, 6], [2, 1.5], [1, 1]] as const)));
        for (let s = 0, i = 0; s < S; s += 2, i++) tmpl.push({ step: s, dur: r.chance(0.5) ? 1.6 : 1.2, tone: pat[i % 8], vel: s % 4 === 0 ? 0.9 : 0.72 });
        break;
      }
      case 'dubline': {
        tmpl.push({ step: 0, dur: r.int(3, 6), tone: 0, vel: 0.95 });
        const pool = [6, 7, 10, 11, 14, 3].filter((s) => s < S);
        const n = r.int(1, 3);
        for (let i = 0; i < n; i++) tmpl.push({ step: r.pick(pool), dur: r.pick([1, 2, 3]), tone: r.weighted([[0, 3], [1, 2], [2, 1.5], [3, 1]] as const), vel: 0.78 });
        break;
      }
      case 'syncopated': {
        const steps = new Set<number>(kick.filter((s) => s < S));
        steps.add(0);
        if (r.chance(0.7)) { const ks = r.pick(kick); if (ks > 0) steps.add(ks - 1); }
        if (r.chance(0.5)) steps.add(r.pick([7, 11, 14].filter((s) => s < S)));
        for (const s of Array.from(steps).sort((a, b) => a - b)) tmpl.push({ step: s, dur: 0, tone: s === 0 ? 0 : r.weighted([[0, 3], [2, 1.5], [1, 1.5], [3, 0.6]] as const), vel: s === 0 ? 0.95 : 0.78 });
        break;
      }
      case 'pulse': {
        const every = r.pick([4, 8]);
        for (let s = 0; s < S; s += every) tmpl.push({ step: s, dur: every * r.pick([0.6, 0.9]), tone: s === 0 ? 0 : r.weighted([[0, 3], [1, 1]] as const), vel: s === 0 ? 0.92 : 0.8 });
        break;
      }
      case 'figure': {
        const e = euclid(r.int(3, 5), S, r.int(0, 3));
        const tones = [0, 1, 2, 0, 3];
        let j = 0;
        e.forEach((on, s) => { if (on) tmpl.push({ step: s, dur: 0, tone: s === 0 ? 0 : tones[j++ % tones.length], vel: s === 0 ? 0.92 : 0.75 }); });
        if (!tmpl.some((n) => n.step === 0)) tmpl.unshift({ step: 0, dur: 0, tone: 0, vel: 0.92 });
        break;
      }
      case 'pedal': break;
    }
    tmpl.sort((a, b) => a.step - b.step);
    // Durations to the next onset where unspecified, slightly detached.
    tmpl.forEach((n, i) => {
      const next = i + 1 < tmpl.length ? tmpl[i + 1].step : S;
      if (n.dur === 0) n.dur = Math.max(1, (next - n.step) * 0.85);
      n.dur = Math.min(n.dur, next - n.step + (i + 1 < tmpl.length ? 0 : 0));
    });

    for (const [s, si] of this.sectionOf(k)) {
      const [w0, w1] = this.window(s, si);
      const ev = this.energyVel(s);
      if (style === 'pedal') {
        for (const sp of this.spans) {
          if (sp.end <= w0 || sp.start >= w1) continue;
          const t = Math.max(sp.start, w0);
          const end = Math.min(sp.end, w1);
          this.push(inst, t, end - t - STEP_TICKS / 2, this.bassRoot(sp.chord), 0.85 * ev, true, inst.patch.glide || undefined);
        }
        continue;
      }
      const density = clamp(si.density, 0.3, 1);
      const keep = tmpl.filter((n, i) => i === 0 || this.W[n.step] + n.vel * 0.3 >= 1.05 - density);
      const lastSection = s.index === this.i.sections.length - 1;
      for (let b = si.enterBar; b < si.exitBar; b++) {
        const barStart = (s.startBar + b) * this.barTicks;
        const thinFactor = lastSection && this.i.dna.ending === 'rhythmicReduction' ? 1 - (b / s.bars) * 0.8 : 1;
        for (const n of keep) {
          if (thinFactor < 1 && n.step !== 0 && this.W[n.step] < 1.1 - thinFactor) continue;
          const gStep = (s.startBar + b) * S + n.step;
          const t = barStart + n.step * STEP_TICKS + this.swing(gStep);
          if (t >= w1) continue;
          const span = this.chordAtTick(t);
          const root = this.bassRoot(span.chord);
          let midi = this.bassTone(n.tone, span.chord, root);
          const nextSpan = span.end < w1 && span.end - t <= 4 * STEP_TICKS && n.step > S / 2 ? this.chordAtTick(span.end) : null;
          if (nextSpan && nextSpan.chord.bassPc !== span.chord.bassPc && n.step !== 0) midi = this.approach(this.bassRoot(nextSpan.chord));
          this.push(inst, t, Math.min(n.dur * STEP_TICKS, w1 - t), clamp(midi, 26, 60), n.vel * ev, n.step === 0);
        }
      }
    }
  }

  // ── Harmony ─────────────────────────────────────────────────────────────
  private melodyPcs(t0: number, t1: number): number[] {
    const pcs = new Set<number>();
    for (const e of this.events) if (e.inst === 0 && e.tick < t1 && e.tick + e.dur > t0 && this.i.instruments[0].role !== 'bass') pcs.add(mod(e.pitch, 12));
    return Array.from(pcs);
  }
  private bassAt(t: number): number | null {
    const b = this.i.instruments.findIndex((x) => x.role === 'bass');
    if (b < 0) return null;
    const active = this.i.sections.some((s) => {
      const si = s.instruments.find((x) => x.inst === b);
      if (!si) return false;
      const [w0, w1] = this.window(s, si);
      return t >= w0 && t < w1;
    });
    return active ? this.bassRoot(this.chordAtTick(t).chord) : null;
  }

  private voicingFor(inst: InstrumentSpec, chord: Chord, t0: number, t1: number, prev: number[] | null, rng: Rng, maxNotes: number, spread: number): number[] {
    return chooseVoicing({
      chord, lo: inst.register[0], hi: inst.register[1], minNotes: 3, maxNotes, prev,
      bass: this.bassAt(t0), allowRootless: true, melodyPcs: this.melodyPcs(t0, t1),
      brightness: FAMILIES[inst.family]?.bright ?? 0.4, spread,
    }, rng);
  }

  private realizeHarmony(k: number): void {
    const inst = this.i.instruments[k];
    const fam = FAMILIES[inst.family];
    const r = this.rng('harmony', k);
    const sustained = fam?.sustained ?? true;
    const style = sustained ? 'sustain' : r.weighted([['pulse', 2], ['arp', fam?.algo === 'modal' ? 3 : 1.2], ['strike', 1.5]] as const);
    const maxNotes = fam?.algo === 'modal' ? 3 : r.pick([4, 4, 5]);
    const spread = sustained ? r.range(0.45, 0.9) : r.range(0.1, 0.5);
    const strumMs = style === 'strike' || style === 'pulse' ? r.range(4, 22) : 0;
    const pulse = (() => {
      const steps = [0];
      const pool = Array.from({ length: this.spb }, (_, s) => s).filter((s) => s > 0 && s % 2 === 0);
      const n = r.int(1, 3);
      for (let i = 0; i < n; i++) steps.push(r.pick(pool));
      return Array.from(new Set(steps)).sort((a, b) => a - b);
    })();
    const arpPattern = r.pick([[0, 1, 2, 1], [0, 2, 1, 2], [0, 1, 2, 3], [2, 1, 0, 1]]);
    const arpStep = this.i.dna.tempo > 100 ? 2 : r.pick([1, 2, 2]);
    let prev: number[] | null = null;
    for (const [s, si] of this.sectionOf(k)) {
      const [w0, w1] = this.window(s, si);
      const ev = this.energyVel(s);
      const vr = this.i.streams.get('harmony', `voicing:${k}:${s.index}`);
      for (const sp of this.spans) {
        if (sp.end <= w0 || sp.start >= w1) continue;
        const t0 = Math.max(sp.start, w0);
        const t1 = Math.min(sp.end, w1);
        const v = this.voicingFor(inst, sp.chord, t0, t1, prev, vr, maxNotes, spread);
        prev = v;
        if (style === 'sustain') {
          v.forEach((m) => this.push(inst, t0, t1 - t0, m, 0.7 * ev));
        } else if (style === 'strike') {
          const every = (t1 - t0) > 2 * this.barTicks ? this.barTicks * (r.chance(0.5) ? 1 : 2) : t1 - t0;
          for (let t = t0; t < t1; t += every) v.forEach((m, j) => this.pushStrum(inst, t, Math.min(every, t1 - t), m, (0.62 + (t === t0 ? 0.1 : 0)) * ev, j * strumMs));
        } else if (style === 'pulse') {
          for (let bar = Math.floor(t0 / this.barTicks); bar * this.barTicks < t1; bar++) {
            pulse.forEach((st, pi) => {
              const t = bar * this.barTicks + st * STEP_TICKS + this.swing(bar * this.spb + st);
              if (t < t0 || t >= t1) return;
              const next = pi + 1 < pulse.length ? pulse[pi + 1] : this.spb;
              const d = Math.min((next - st) * STEP_TICKS * 0.8, t1 - t);
              v.forEach((m, j) => this.pushStrum(inst, t, d, m, (st === 0 ? 0.68 : 0.55) * ev, j * strumMs * 0.5));
            });
          }
        } else {
          let j = 0;
          for (let t = t0; t < t1; t += arpStep * STEP_TICKS, j++) {
            const idx = arpPattern[j % arpPattern.length] % v.length;
            this.push(inst, t + this.swing(Math.round(t / STEP_TICKS)), arpStep * STEP_TICKS * 1.6, v[idx], (0.5 + this.W[mod(Math.round(t / STEP_TICKS), this.spb)] * 0.2) * ev);
          }
        }
      }
    }
  }

  private pushStrum(inst: InstrumentSpec, t: number, d: number, m: number, vel: number, strum: number): void {
    const before = this.events.length;
    this.push(inst, t, d, m, vel);
    if (strum > 0 && this.events.length > before) this.events[this.events.length - 1].offsetMs = Math.round((this.events[this.events.length - 1].offsetMs + strum) * 100) / 100;
  }

  private realizeGesture(k: number): void {
    const inst = this.i.instruments[k];
    const lib = this.i.library;
    const r = this.rng('gesture', k);
    let gesture: Motif;
    if (k === 0) gesture = lib.primary;
    else {
      const offbeat = this.i.dna.grooveFamily === 'dub' || r.chance(0.35);
      const steps = offbeat ? Array.from({ length: this.spb }, (_, s) => s).filter((s) => s % 4 === 2)
        : [0, r.pick([3, 6, 7]), r.pick([10, 11, 12])].filter((s) => s < this.spb);
      gesture = { id: 'G', parent: null, kind: 'chordGesture', pitchMode: 'chord', cycleSteps: this.spb, lineage: [], similarity: 0,
        notes: steps.map((s, i) => ({ step: s, dur: offbeat ? 1.2 : 2.5, deg: [0, 0, 1, -1][i % 4], vel: 0.6 })) };
    }
    let prev: number[] | null = null;
    const maxNotes = r.pick([3, 4]);
    for (const [s, si] of this.sectionOf(k)) {
      const m = k === 0 ? (lib.get(si.motifId ?? '') ?? gesture) : gesture;
      const [w0, w1] = this.window(s, si);
      const cycle = m.cycleSteps * STEP_TICKS;
      const origin = s.startBar * this.barTicks;
      const vr = this.i.streams.get('harmony', `gesture:${k}:${s.index}`);
      const ev = this.energyVel(s);
      let lastChord: Chord | null = null;
      let v: number[] = [];
      for (let c = origin + Math.floor((w0 - origin) / cycle) * cycle; c < w1; c += cycle) {
        for (const n of m.notes) {
          const gStep = Math.round(c / STEP_TICKS) + n.step;
          const t = c + n.step * STEP_TICKS + this.swing(gStep);
          if (t < w0 || t >= w1) continue;
          const sp = this.chordAtTick(t);
          if (sp.chord !== lastChord) {
            v = this.voicingFor(inst, sp.chord, sp.start, sp.end, prev, vr, maxNotes, 0.25);
            prev = v; lastChord = sp.chord;
          }
          // Gesture degree rotates the voicing (inversion up/down) for top-line movement.
          let vv = v.slice();
          const shift = Math.round(n.deg);
          if (shift > 0) for (let i = 0; i < shift; i++) { const lo = vv.shift()!; vv.push(lo + 12); }
          if (shift < 0) for (let i = 0; i < -shift; i++) { const hi = vv.pop()!; vv.unshift(hi - 12); }
          vv = vv.map((x) => (x > inst.register[1] + 3 ? x - 12 : x < inst.register[0] - 3 ? x + 12 : x));
          vv.forEach((mm, j) => this.pushStrum(inst, t, Math.min(n.dur * STEP_TICKS, w1 - t), mm, n.vel * ev, j * 3));
        }
      }
    }
  }

  // ── Percussion ──────────────────────────────────────────────────────────
  private realizePercussion(k: number): void {
    const inst = this.i.instruments[k];
    const groove = this.i.grooves[k];
    if (!groove || !inst.kit) return;
    const r = this.rng('perc', k);
    const S = this.spb;
    const respond = ['broken', 'downtempo', 'interlocking', 'microsound'].includes(this.i.dna.grooveFamily) && inst.role !== 'rhythmAnchor';
    const respPiece = inst.kit.findIndex((p) => ['wood', 'click', 'object', 'rim', 'tick'].includes(p.type));
    const lastIdx = this.i.sections.length - 1;
    for (const [s, si] of this.sectionOf(k)) {
      const pats = s.values.variation > 0.55 ? groove.variant : groove.patterns;
      for (let b = si.enterBar; b < si.exitBar; b++) {
        let density = si.density;
        if (s.index === lastIdx && this.i.dna.ending === 'rhythmicReduction') density *= 1 - (b / s.bars) * 0.9;
        const barStart = (s.startBar + b) * this.barTicks;
        const ev = this.energyVel(s);
        for (const p of pats) {
          const thinned = thinHits(p, density, this.W);
          const map = new Map(thinned.map((h) => [h.step, h]));
          for (let j = 0; j < S; j++) {
            const g = (s.startBar + b) * S + j;
            const h = map.get(mod(g, p.cycle));
            if (!h) continue;
            const t = barStart + j * STEP_TICKS + this.swing(g);
            this.push(inst, t, STEP_TICKS, p.piece, h.vel * ev, p.anchor);
          }
        }
        // Answer gaps in the primary motif.
        if (respond && respPiece >= 0 && r.chance(0.6)) {
          const onsets = this.events.filter((e) => e.inst === 0 && e.tick >= barStart && e.tick < barStart + this.barTicks).map((e) => Math.round((e.tick - barStart) / STEP_TICKS));
          if (onsets.length) {
            const sorted = Array.from(new Set(onsets)).sort((a, b) => a - b);
            for (let i = 0; i < sorted.length; i++) {
              const next = i + 1 < sorted.length ? sorted[i + 1] : S;
              if (next - sorted[i] >= 4 && r.chance(0.35)) {
                const st = sorted[i] + 2 + (r.chance(0.5) ? 1 : 0);
                if (st < S) this.push(inst, barStart + st * STEP_TICKS, STEP_TICKS, respPiece, 0.32 * ev);
              }
            }
          }
        }
      }
    }
  }

  // ── Textures ────────────────────────────────────────────────────────────
  private realizeTexture(k: number): void {
    const inst = this.i.instruments[k];
    const r = this.rng('texture', k);
    const fam = inst.family;
    const carrierEvents = this.events.filter((e) => e.inst === 0);
    const delaySteps = r.pick([3, 6, 8, 12, 10]);
    for (const [s, si] of this.sectionOf(k)) {
      const [w0, w1] = this.window(s, si);
      const ev = this.energyVel(s);
      switch (fam) {
        case 'magneticDust':
          this.push(inst, w0, w1 - w0, 60, 0.8);
          break;
        case 'haze': case 'aether': {
          for (const sp of this.spans) {
            if (sp.end <= w0 || sp.start >= w1) continue;
            const t0 = Math.max(sp.start, w0), t1 = Math.min(sp.end, w1);
            const tones = this.chordTones(sp.chord, inst.register[0] + 2).filter((m) => m <= inst.register[1]);
            const pick = fam === 'aether' ? tones.slice(-2) : [tones[0], tones[Math.min(2, tones.length - 1)]];
            Array.from(new Set(pick)).forEach((m) => this.push(inst, t0, t1 - t0, m, 0.55));
          }
          break;
        }
        case 'afterimage': case 'refraction': {
          const src = carrierEvents.filter((e) => e.tick + delaySteps * STEP_TICKS >= w0 && e.tick + delaySteps * STEP_TICKS < w1);
          const prob = fam === 'afterimage' ? 0.45 : 0.3;
          for (const e of src) {
            if (!r.chance(prob)) continue;
            const t = e.tick + delaySteps * STEP_TICKS;
            let midi: number;
            if (fam === 'refraction') {
              const d = this.i.mel.nearestDegree(e.pitch);
              midi = this.i.mel.degreeToMidi(d + r.pick([4, 7]));
            } else midi = e.pitch + 12;
            const chord = this.chordAtTick(t).chord;
            if (relationToChord(mod(midi, 12), chord) === 'avoid') continue;
            this.push(inst, t, Math.min(e.dur * 1.5, w1 - t), this.inRegister(midi, inst), e.vel * 0.45);
          }
          break;
        }
        case 'particles': {
          const S = this.spb;
          const pattern = Array.from({ length: S }, (_, j) => j).filter(() => r.chance(0.18 + s.values.atmosphere * 0.25));
          for (let b = si.enterBar; b < si.exitBar; b++) {
            const barStart = (s.startBar + b) * this.barTicks;
            for (const j of pattern) {
              if (r.chance(0.2)) continue;
              const t = barStart + j * STEP_TICKS;
              const sp = this.chordAtTick(t);
              const tones = this.chordTones(sp.chord, inst.register[0]).concat(this.chordTones(sp.chord, inst.register[0] + 12));
              this.push(inst, t, STEP_TICKS, this.inRegister(r.pick(tones), inst), 0.3 + r.next() * 0.3);
            }
          }
          break;
        }
        case 'driftwood': {
          for (const sp of this.spans) {
            if (sp.end <= w0 || sp.start >= w1) continue;
            const tones = this.chordTones(sp.chord, inst.register[0] + 2);
            const n = r.int(1, 2);
            for (let i = 0; i < n; i++) {
              const t = Math.max(sp.start, w0) + r.pick([2, 3, 6, 7, 10, 11]) * STEP_TICKS + i * this.barTicks;
              if (t >= Math.min(sp.end, w1)) continue;
              this.push(inst, t, this.barTicks, r.pick(tones), 0.45 + r.next() * 0.2);
            }
          }
          break;
        }
        case 'vapor': {
          // Reversed swells that bloom into chord changes.
          for (const sp of this.spans) {
            if (sp.start <= w0 || sp.start > w1 || !r.chance(0.5)) continue;
            const len = this.barTicks * (r.chance(0.5) ? 1 : 2);
            const t = sp.start - len;
            if (t < w0) continue;
            const tones = this.chordTones(sp.chord, inst.register[0] + 4);
            [tones[0], tones[tones.length - 1]].forEach((m) => this.push(inst, t, len, m, 0.6));
          }
          break;
        }
        case 'residue': {
          // Quiet remnants of earlier motif variants (musical memory).
          const earlier = this.i.sections.slice(0, s.index).map((x) => x.instruments.find((y) => y.inst === 0)?.motifId).filter(Boolean) as string[];
          const m = earlier.length ? this.i.library.get(r.pick(earlier)) : this.i.library.primary;
          if (!m || m.pitchMode !== 'scale') break;
          const A = this.anchor(m, inst);
          for (let b = si.enterBar; b < si.exitBar; b += r.pick([2, 3, 4])) {
            const frag = m.notes.slice(0, Math.min(3, m.notes.length));
            const barStart = (s.startBar + b) * this.barTicks;
            for (const n of frag) {
              const t = barStart + Math.round(n.step) * STEP_TICKS;
              if (t >= w1) continue;
              const deg = this.fitDegree(n.deg + A, this.chordAtTick(t).chord, true, true);
              this.push(inst, t, n.dur * STEP_TICKS, this.inRegister(this.i.mel.degreeToMidi(deg), inst), 0.35);
            }
          }
          break;
        }
        default: {
          for (const sp of this.spans) {
            if (sp.end <= w0 || sp.start >= w1) continue;
            const t0 = Math.max(sp.start, w0);
            this.push(inst, t0, Math.min(sp.end, w1) - t0, this.chordTones(sp.chord, inst.register[0] + 2)[0], 0.5 * ev);
          }
        }
      }
    }
  }

  // ── Transitions ─────────────────────────────────────────────────────────
  private applyTransitions(): void {
    const insts = this.i.instruments;
    const sustainedLayer = (inst: InstrumentSpec) => inst.group === 'texture' || inst.group === 'harmony';
    for (const s of this.i.sections) {
      if (s.index === 0) continue;
      const T = s.startBar * this.barTicks;
      const prev = this.i.sections[s.index - 1];
      if (s.transitionIn === 'breath') {
        const L = 2 * STEP_TICKS;
        this.events = this.events.filter((e) => !(e.tick >= T - L && e.tick < T && !sustainedLayer(insts[e.inst])));
      } else if (s.transitionIn === 'dropout') {
        const L = prev.bars >= 8 ? this.barTicks : this.barTicks / 2;
        this.events = this.events.filter((e) => !(e.tick >= T - L && e.tick < T && !sustainedLayer(insts[e.inst])));
        // Shorten notes ringing into the gap.
        for (const e of this.events) if (e.tick < T - L && e.tick + e.dur > T - L && !sustainedLayer(insts[e.inst])) e.dur = T - L - e.tick;
      } else if (s.transitionIn === 'fill') {
        const anchor = prev.instruments.find((x) => insts[x.inst].role === 'rhythmAnchor');
        if (anchor) {
          const inst = insts[anchor.inst];
          const kit = inst.kit ?? [];
          const piece = kit.findIndex((p) => p.type === 'tom' || p.type === 'wood' || p.type === 'object');
          const sn = kit.findIndex((p) => p.type === 'snare' || p.type === 'rim');
          const fp = piece >= 0 ? piece : sn;
          if (fp >= 0) {
            const L = 4 * STEP_TICKS;
            this.events = this.events.filter((e) => !(e.inst === inst.index && e.tick >= T - L && e.tick < T && e.pitch !== kit.findIndex((p) => p.type === 'kick')));
            const r = this.rng('fill', s.index);
            const steps = r.pick([[0, 1, 2, 3], [0, 2, 3], [1, 2, 3], [0, 2]]);
            steps.forEach((st, j) => this.push(inst, T - L + st * STEP_TICKS, STEP_TICKS, fp, 0.35 + j * 0.1));
          }
        }
      }
    }
  }

  // ── Endings ─────────────────────────────────────────────────────────────
  private applyEnding(): void {
    const dna = this.i.dna;
    const insts = this.i.instruments;
    const last = this.i.sections[this.i.sections.length - 1];
    const end = this.i.musicEndTick;
    const lastBar = end - this.barTicks;
    switch (dna.ending) {
      case 'finalAccent': {
        this.events = this.events.filter((e) => e.tick < lastBar);
        for (const e of this.events) if (e.tick + e.dur > lastBar) e.dur = Math.max(STEP_TICKS, lastBar - e.tick);
        const chord = this.chordAtTick(lastBar - 1).chord;
        const tonicChord = this.i.progressions.find((p) => p.id === 'PR')?.chords.slice(-1)[0].chord ?? chord;
        insts.forEach((inst) => {
          const active = last.instruments.some((x) => x.inst === inst.index);
          if (!active) return;
          const beat = 4 * STEP_TICKS;
          if (inst.group === 'percussion') {
            const kick = inst.kit?.findIndex((p) => p.type === 'kick') ?? -1;
            const pc = kick >= 0 ? kick : 0;
            this.push(inst, lastBar, STEP_TICKS, pc, 0.8, true);
          } else if (inst.role === 'bass') this.push(inst, lastBar, beat * 2, this.bassRoot(tonicChord), 0.9, true);
          else if (inst.role === 'harmony' || inst.role === 'chordGesture') {
            const v = this.voicingFor(inst, tonicChord, lastBar, end, null, this.rng('accent', inst.index), 4, 0.5);
            v.forEach((m) => this.push(inst, lastBar, beat * 3, m, 0.75));
          } else if (inst.index === 0) {
            const m = this.inRegister(this.i.mel.degreeToMidi(this.i.mel.nearestDegree((inst.register[0] + inst.register[1]) / 2) - mod(this.i.mel.nearestDegree((inst.register[0] + inst.register[1]) / 2), this.i.mel.size)), inst);
            this.push(inst, lastBar, beat * 2, m, 0.8);
          }
        });
        break;
      }
      case 'sustainedChord': case 'harmonicResolution': {
        // Final chord: harmonic layers hold it to the end; other voices finish with it.
        const finalSpan = this.spans[this.spans.length - 1];
        const t0 = finalSpan.start;
        for (const e of this.events) {
          const inst = insts[e.inst];
          if (e.tick >= t0) continue;
          if (e.tick + e.dur > t0 && inst.group !== 'harmony' && inst.group !== 'texture') e.dur = Math.max(STEP_TICKS, t0 - e.tick + STEP_TICKS);
        }
        this.events = this.events.filter((e) => {
          if (e.tick < t0) return true;
          const inst = insts[e.inst];
          return inst.group === 'harmony' || inst.group === 'texture' || (inst.role === 'bass' && e.tick === t0) || (e.inst === 0 && e.tick < t0 + this.barTicks);
        });
        // Re-voice the held chord once, sustained.
        const holders = insts.filter((x) => (x.role === 'harmony' || x.role === 'atmosphere') && last.instruments.some((y) => y.inst === x.index));
        for (const h of holders) {
          this.events = this.events.filter((e) => !(e.inst === h.index && e.tick >= t0));
          const v = this.voicingFor(h, finalSpan.chord, t0, end, null, this.rng('final', h.index), 5, 0.7);
          v.forEach((m) => this.push(h, t0, end - t0, m, 0.62));
        }
        if (!insts.some((x) => x.role === 'bass')) break;
        const b = insts.find((x) => x.role === 'bass')!;
        if (last.instruments.some((y) => y.inst === b.index) && !this.events.some((e) => e.inst === b.index && e.tick === t0)) {
          this.push(b, t0, end - t0, this.bassRoot(finalSpan.chord), 0.8, true);
        }
        break;
      }
      case 'motifReturn': case 'decayingPhrase': {
        // Others make way in the final bars; the last motif note is lengthened.
        const cut = end - this.barTicks * Math.min(2, Math.max(1, Math.floor(last.bars / 4)));
        this.events = this.events.filter((e) => e.inst === 0 || e.tick < cut || insts[e.inst].group === 'texture');
        const mine = this.events.filter((e) => e.inst === 0);
        const lastNote = mine[mine.length - 1];
        if (lastNote) {
          const chordTones = this.chordAtTick(lastNote.tick).chord.tones.map((t) => t.pc);
          if (!chordTones.includes(mod(lastNote.pitch, 12)) && insts[0].role !== 'bass') {
            const d = this.i.mel.nearestDegree(lastNote.pitch);
            for (const dd of [0, -1, 1, -2, 2]) {
              const m = this.i.mel.degreeToMidi(d + dd);
              if (chordTones.includes(mod(m, 12))) { lastNote.pitch = m; break; }
            }
          }
          lastNote.dur = Math.max(lastNote.dur, Math.min(end - lastNote.tick, this.barTicks * 2));
        }
        if (dna.ending === 'decayingPhrase') this.events = this.events.filter((e) => e.inst === 0 || e.tick < cut);
        break;
      }
      default: break;
    }
  }

  // ── Automation ──────────────────────────────────────────────────────────
  private automation(): AutomationLane[] {
    const lanes: AutomationLane[] = [];
    const insts = this.i.instruments;
    const sustainedAlgo = (x: InstrumentSpec) => ['noiseBed', 'breath', 'formant'].includes(x.algo) || FAMILIES[x.family]?.sustained === true;
    for (const inst of insts) {
      const pts: [number, number][] = [];
      let wasActive = false;
      for (const s of this.i.sections) {
        const si = s.instruments.find((x) => x.inst === inst.index);
        const T = s.startBar * this.barTicks;
        if (!si) { wasActive = false; continue; }
        const enterT = T + si.enterBar * this.barTicks;
        const target = si.levelDb;
        if (!wasActive || si.enterBar > 0) {
          if (sustainedAlgo(inst)) {
            const fade = this.barTicks * (inst.role === 'atmosphere' ? 2 : 1);
            pts.push([enterT, target - 18], [enterT + fade, target]);
          } else pts.push([enterT, target]);
        } else {
          // Smooth level change across the boundary (one beat for rhythm, one bar for sustained).
          const ramp = sustainedAlgo(inst) ? this.barTicks : 4 * STEP_TICKS;
          pts.push([Math.max(0, T - ramp / 2), pts.length ? pts[pts.length - 1][1] : target], [T + ramp / 2, target]);
        }
        if (s.index === this.i.sections.length - 1 && this.i.dna.ending === 'texturalDisappearance' && (inst.role === 'texture' || inst.role === 'atmosphere')) {
          pts.push([T + si.enterBar * this.barTicks + this.barTicks, target], [this.i.musicEndTick, target - 40]);
        }
        wasActive = si.exitBar >= s.bars;
      }
      if (pts.length) lanes.push({ inst: inst.index, param: 'gain', points: dedupe(pts) });
    }
    // Global lanes: brightness, reverb depth, delay amount, width, with transition gestures.
    const bright: [number, number][] = [], rev: [number, number][] = [], dly: [number, number][] = [], wid: [number, number][] = [];
    for (const s of this.i.sections) {
      const T = s.startBar * this.barTicks;
      const v = s.values;
      const b = 0.72 + v.bright * 0.5, rv = 0.7 + v.depth * 0.7, wd = 0.75 + v.width * 0.45;
      const ramp = 2 * this.barTicks;
      const prevB = bright.length ? bright[bright.length - 1][1] : b;
      if (s.transitionIn === 'filterBlend' && s.index > 0) bright.push([T - ramp, prevB], [T, prevB * 0.55], [T + ramp, b]);
      else bright.push([T, prevB], [T + ramp, b]);
      const prevR = rev.length ? rev[rev.length - 1][1] : rv;
      if (s.transitionIn === 'swell' && s.index > 0) rev.push([T - this.barTicks, prevR], [T - STEP_TICKS, prevR * 2.2], [T + this.barTicks, rv]);
      else rev.push([T, prevR], [T + ramp, rv]);
      const prevD = dly.length ? dly[dly.length - 1][1] : 1;
      if (s.transitionIn === 'echoThrow' && s.index > 0) dly.push([T - 4 * STEP_TICKS, prevD], [T - STEP_TICKS, prevD * 3], [T + 2 * STEP_TICKS, 1]);
      else dly.push([T, prevD], [T + ramp, 1]);
      const prevW = wid.length ? wid[wid.length - 1][1] : wd;
      wid.push([T, prevW], [T + ramp, wd]);
    }
    lanes.push({ inst: -1, param: 'bright', points: dedupe(bright) });
    lanes.push({ inst: -1, param: 'reverb', points: dedupe(rev) });
    lanes.push({ inst: -1, param: 'delay', points: dedupe(dly) });
    lanes.push({ inst: -1, param: 'width', points: dedupe(wid) });
    return lanes;
  }
}

function dedupe(pts: [number, number][]): [number, number][] {
  const sorted = pts.map((p) => [Math.max(0, Math.round(p[0])), Math.round(p[1] * 1000) / 1000] as [number, number]).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const p of sorted) {
    if (out.length && out[out.length - 1][0] === p[0]) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}
