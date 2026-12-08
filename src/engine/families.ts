/**
 * Instrument family catalogue.
 *
 * Each family = a synthesis algorithm + a curated, musically safe parameter space.
 * Patches are drawn from the 'synthesis' stream inside those ranges, then nudged
 * by the composition's production aesthetic (warmth, tape, detune, brightness).
 * Nothing is exposed to unrestricted randomisation.
 */
import type { Rng } from './rng.ts';
import type { Algo, DrumPiece } from './types.ts';

export type Category = 'harmony' | 'melodic' | 'bass' | 'perc' | 'texture';

export interface PatchContext {
  warmth: number; brightness: number; detune: number; tape: number; psychedelia: number; tempo: number; dust: number;
}

export interface FamilyDef {
  id: string;
  label: string;
  category: Category;
  algo: Algo;
  poly: number;
  /** Typical spectral brightness 0..1, informs EQ and presence control. */
  bright: number;
  sustained: boolean;
  patch: (r: Rng, c: PatchContext) => Record<string, number>;
}

const R = (r: Rng, lo: number, hi: number) => Math.round(r.range(lo, hi) * 1000) / 1000;
const bright = (c: PatchContext) => 0.75 + c.brightness * 0.5 - c.warmth * 0.15;

const MARIMBA = { r2: 3.99, r3: 9.15, r4: 15.4, a2: 0.35, a3: 0.12, a4: 0.04 };
const VIBE = { r2: 4.0, r3: 10.0, r4: 17.6, a2: 0.25, a3: 0.08, a4: 0.03 };
const KALIMBA = { r2: 5.4, r3: 11.6, r4: 19.2, a2: 0.18, a3: 0.06, a4: 0.02 };
const BAR = { r2: 2.76, r3: 5.4, r4: 8.9, a2: 0.3, a3: 0.12, a4: 0.05 };

export const FAMILIES: Record<string, FamilyDef> = {
  // ── Harmonic ────────────────────────────────────────────────────────────
  analogClouds: {
    id: 'analogClouds', label: 'Analog Clouds', category: 'harmony', algo: 'subtractive', poly: 8, bright: 0.45, sustained: true,
    patch: (r, c) => ({
      saw: R(r, 0.2, 0.45), tri: R(r, 0.4, 0.7), pulse: R(r, 0, 0.3), sine: R(r, 0.1, 0.3), pw: R(r, 0.3, 0.45),
      detune: 3 + c.detune * R(r, 3, 7), sub: 0, cutoff: R(r, 700, 1700) * bright(c), keytrack: R(r, 0.35, 0.6),
      reso: R(r, 0.05, 0.2), envAmt: R(r, 200, 800), fA: R(r, 0.2, 1.5), fD: R(r, 1, 3), fS: R(r, 0.4, 0.7),
      aA: R(r, 0.3, 1.6), aD: 1, aS: 0.85, aR: R(r, 1.2, 3), drift: R(r, 2, 5), drive: R(r, 0.08, 0.25),
      pwmRate: R(r, 0.1, 0.4), pwmDepth: R(r, 0.04, 0.12), vibRate: 0, vibDepth: 0, vibDelay: 0, glide: 0, noise: 0,
    }),
  },
  electricDreams: {
    id: 'electricDreams', label: 'Electric Dreams', category: 'harmony', algo: 'fm', poly: 8, bright: 0.55, sustained: false,
    patch: (r, c) => ({
      ratio: 1, index: Math.min(2.8, R(r, 1.2, 2.4) * bright(c)), indexDecay: R(r, 0.4, 1.2), indexSustain: R(r, 0.1, 0.25),
      tineRatio: r.pick([14, 11, 7]), tineLevel: R(r, 0.04, 0.1), tineDecay: R(r, 0.08, 0.2), feedback: R(r, 0, 0.04),
      aA: R(r, 0.002, 0.006), aD: R(r, 1.6, 3.6), aS: R(r, 0, 0.12), aR: R(r, 0.25, 0.6),
      tremRate: R(r, 3, 5.5), tremDepth: R(r, 0.04, 0.22) * (0.5 + c.psychedelia), velToIndex: R(r, 0.5, 0.9), drift: R(r, 1, 3),
    }),
  },
  magneticChoir: {
    id: 'magneticChoir', label: 'Magnetic Choir', category: 'harmony', algo: 'formant', poly: 6, bright: 0.4, sustained: true,
    patch: (r, c) => ({
      flavor: r.pick([0, 1, 2]), vowelA: r.int(0, 4), vowelB: r.int(0, 4), morphRate: R(r, 0.03, 0.12), saw: R(r, 0.5, 0.8),
      pulse: R(r, 0.2, 0.5), q: R(r, 4, 8), wobble: 2 + c.tape * R(r, 2, 6), breath: R(r, 0.02, 0.07), detune: 3 + c.detune * 5,
      aA: R(r, 0.4, 1.5), aD: 1, aS: 0.9, aR: R(r, 1.5, 3), drift: R(r, 2, 5),
    }),
  },
  resonantWood: {
    id: 'resonantWood', label: 'Resonant Wood', category: 'harmony', algo: 'modal', poly: 10, bright: 0.4, sustained: false,
    patch: (r) => {
      const m = r.pick([MARIMBA, VIBE, KALIMBA]);
      return {
        ...m, decay: R(r, 0.8, 2.6), hardness: R(r, 0.25, 0.55), noise: R(r, 0.02, 0.08),
        tremRate: m === VIBE ? R(r, 3, 5.5) : 0, tremDepth: m === VIBE ? R(r, 0.15, 0.35) : 0, aR: R(r, 0.08, 0.2),
      };
    },
  },
  velvetKeys: {
    id: 'velvetKeys', label: 'Velvet Keys', category: 'harmony', algo: 'additive', poly: 8, bright: 0.4, sustained: false,
    patch: (r, c) => ({
      n: 8, p1: 1, p2: R(r, 0.3, 0.5), p3: R(r, 0.1, 0.22), p4: R(r, 0.06, 0.14), p5: R(r, 0.03, 0.07), p6: R(r, 0.015, 0.04),
      p7: 0.01, p8: 0.006, sub: 0, stretch: R(r, 0.0001, 0.0004), decay: R(r, 1.4, 3), tilt: R(r, 0.6, 1.2),
      aA: R(r, 0.003, 0.008), aS: 0, aR: R(r, 0.3, 0.6), hammer: R(r, 0.02, 0.06) * bright(c),
      shimmerRate: 0, shimmerDepth: 0, drift: R(r, 1, 2.5),
    }),
  },
  solarOrgan: {
    id: 'solarOrgan', label: 'Solar Organ', category: 'harmony', algo: 'additive', poly: 8, bright: 0.5, sustained: true,
    patch: (r) => ({
      n: 8, p1: 1, p2: R(r, 0.3, 0.7), p3: R(r, 0.1, 0.4), p4: R(r, 0.1, 0.35), p5: R(r, 0, 0.08), p6: R(r, 0.04, 0.15),
      p7: 0, p8: R(r, 0.02, 0.08), sub: R(r, 0.15, 0.45), stretch: 0, decay: 30, tilt: 0,
      aA: R(r, 0.02, 0.08), aS: 1, aR: R(r, 0.15, 0.4), hammer: 0, shimmerRate: R(r, 0.3, 0.9), shimmerDepth: R(r, 0.05, 0.15), drift: R(r, 0.5, 1.5),
    }),
  },
  glassBloom: {
    id: 'glassBloom', label: 'Glass Bloom', category: 'harmony', algo: 'additive', poly: 8, bright: 0.6, sustained: false,
    patch: (r) => ({
      n: 6, p1: 1, p2: R(r, 0.1, 0.2), p3: R(r, 0.15, 0.3), p4: R(r, 0.05, 0.12), p5: R(r, 0.04, 0.09), p6: R(r, 0.02, 0.05),
      p7: 0, p8: 0, sub: 0, stretch: R(r, 0.0003, 0.0009), decay: R(r, 3, 6), tilt: R(r, 0.8, 1.6),
      aA: R(r, 0.04, 0.35), aS: 0, aR: R(r, 0.8, 1.6), hammer: 0, shimmerRate: R(r, 0.1, 0.4), shimmerDepth: R(r, 0.05, 0.12), drift: R(r, 1, 3),
    }),
  },
  // ── Melodic ─────────────────────────────────────────────────────────────
  softLead: {
    id: 'softLead', label: 'Soft Analog Lead', category: 'melodic', algo: 'subtractive', poly: 2, bright: 0.45, sustained: true,
    patch: (r, c) => ({
      saw: R(r, 0.15, 0.3), tri: R(r, 0.5, 0.7), pulse: 0, sine: R(r, 0.15, 0.3), pw: 0.5, detune: 2 + c.detune * 3, sub: 0,
      cutoff: R(r, 1200, 2200) * bright(c), keytrack: 0.5, reso: R(r, 0.1, 0.22), envAmt: R(r, 300, 900), fA: R(r, 0.01, 0.08),
      fD: R(r, 0.3, 0.8), fS: 0.5, aA: R(r, 0.012, 0.05), aD: 0.5, aS: 0.85, aR: R(r, 0.2, 0.5), drift: R(r, 2, 4), drive: R(r, 0.1, 0.25),
      pwmRate: 0, pwmDepth: 0, vibRate: R(r, 4.5, 5.5), vibDepth: R(r, 6, 13), vibDelay: R(r, 0.2, 0.5), glide: R(r, 30, 90), noise: 0,
    }),
  },
  roundPluck: {
    id: 'roundPluck', label: 'Rounded Pluck', category: 'melodic', algo: 'subtractive', poly: 6, bright: 0.5, sustained: false,
    patch: (r, c) => ({
      saw: R(r, 0.3, 0.5), tri: R(r, 0.2, 0.4), pulse: R(r, 0.1, 0.3), sine: 0.2, pw: R(r, 0.25, 0.45), detune: 2 + c.detune * 4, sub: 0,
      cutoff: R(r, 380, 700), keytrack: 0.6, reso: R(r, 0.1, 0.25), envAmt: R(r, 1400, 2800) * bright(c), fA: 0.001,
      fD: R(r, 0.15, 0.35), fS: 0, aA: 0.002, aD: R(r, 0.5, 1.2), aS: 0, aR: 0.2, drift: R(r, 1, 3), drive: R(r, 0.1, 0.3),
      pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: 0, noise: 0,
    }),
  },
  breathFlute: {
    id: 'breathFlute', label: 'Breath Flute', category: 'melodic', algo: 'breath', poly: 3, bright: 0.35, sustained: true,
    patch: (r, c) => ({
      h2: R(r, 0.12, 0.3), h3: R(r, 0.04, 0.14), noise: R(r, 0.06, 0.16), noiseQ: R(r, 3, 8), chiff: R(r, 0.15, 0.4),
      vibRate: R(r, 4.3, 5.4), vibDepth: R(r, 5, 12), vibDelay: R(r, 0.15, 0.4), aA: R(r, 0.04, 0.1), aD: 0.3, aS: 0.85,
      aR: R(r, 0.15, 0.3), drift: 2 + c.tape * 4, tone: R(r, 2500, 5000),
    }),
  },
  resonantPluck: {
    id: 'resonantPluck', label: 'Resonant Pluck', category: 'melodic', algo: 'karplus', poly: 6, bright: 0.45, sustained: false,
    patch: (r, c) => ({
      decay: R(r, 1.2, 3.5), brightness: R(r, 0.35, 0.65) * (0.8 + c.brightness * 0.3), pickPos: R(r, 0.12, 0.3),
      excite: R(r, 2000, 4500), body: R(r, 0, 0.3), subMix: 0, aR: 0.15,
    }),
  },
  warmMallet: {
    id: 'warmMallet', label: 'Warm Mallet', category: 'melodic', algo: 'modal', poly: 6, bright: 0.4, sustained: false,
    patch: (r) => {
      const m = r.pick([MARIMBA, KALIMBA, BAR, VIBE]);
      return { ...m, decay: R(r, 0.6, 1.8), hardness: R(r, 0.2, 0.45), noise: R(r, 0.02, 0.06), tremRate: 0, tremDepth: 0, aR: 0.1 };
    },
  },
  fmMelody: {
    id: 'fmMelody', label: 'Delicate FM', category: 'melodic', algo: 'fm', poly: 4, bright: 0.55, sustained: true,
    patch: (r, c) => ({
      ratio: r.pick([1, 2, 3]), index: Math.min(1.6, R(r, 0.6, 1.4) * bright(c)), indexDecay: R(r, 0.3, 0.8), indexSustain: R(r, 0.2, 0.4),
      tineRatio: 0, tineLevel: 0, tineDecay: 0.1, feedback: R(r, 0, 0.03), aA: R(r, 0.005, 0.02), aD: 0.6, aS: R(r, 0.5, 0.75),
      aR: R(r, 0.2, 0.45), tremRate: 0, tremDepth: 0, velToIndex: 0.5, drift: R(r, 1, 3), vibRate: R(r, 4.5, 5.5), vibDepth: R(r, 3, 8),
    }),
  },
  tapeLead: {
    id: 'tapeLead', label: 'Tape Melody', category: 'melodic', algo: 'subtractive', poly: 3, bright: 0.35, sustained: true,
    patch: (r, c) => ({
      saw: 0.1, tri: R(r, 0.4, 0.6), pulse: R(r, 0.4, 0.6), sine: 0.1, pw: R(r, 0.3, 0.45), detune: 3 + c.detune * 5, sub: 0,
      cutoff: R(r, 900, 1500), keytrack: 0.5, reso: 0.1, envAmt: R(r, 200, 600), fA: 0.02, fD: 0.6, fS: 0.6, aA: R(r, 0.015, 0.05),
      aD: 0.4, aS: 0.8, aR: R(r, 0.2, 0.45), drift: R(r, 3, 6), drive: R(r, 0.15, 0.3), pwmRate: R(r, 0.2, 0.6), pwmDepth: 0.08,
      vibRate: R(r, 4, 5), vibDepth: R(r, 4, 9), vibDelay: 0.3, glide: R(r, 20, 60), noise: 0,
    }),
  },
  liquidLead: {
    id: 'liquidLead', label: 'Liquid Tone', category: 'melodic', algo: 'subtractive', poly: 2, bright: 0.4, sustained: true,
    patch: (r, c) => ({
      saw: R(r, 0.1, 0.2), tri: R(r, 0.35, 0.5), pulse: 0, sine: R(r, 0.45, 0.6), pw: 0.5, detune: 4 + c.detune * 6, sub: 0,
      cutoff: R(r, 1100, 1900) * bright(c), keytrack: 0.5, reso: R(r, 0.15, 0.3), envAmt: R(r, 300, 700), fA: 0.05, fD: 0.8, fS: 0.6,
      aA: R(r, 0.02, 0.08), aD: 0.5, aS: 0.9, aR: R(r, 0.3, 0.6), drift: R(r, 4, 8), drive: R(r, 0.15, 0.3), pwmRate: 0, pwmDepth: 0,
      vibRate: R(r, 3, 4.5), vibDepth: R(r, 10, 20), vibDelay: R(r, 0.1, 0.3), glide: R(r, 80, 180), noise: 0,
    }),
  },
  subduedArp: {
    id: 'subduedArp', label: 'Subdued Arp', category: 'melodic', algo: 'subtractive', poly: 4, bright: 0.45, sustained: false,
    patch: (r, c) => ({
      saw: R(r, 0.2, 0.4), tri: 0.2, pulse: R(r, 0.4, 0.6), sine: 0.1, pw: R(r, 0.25, 0.4), detune: 2 + c.detune * 3, sub: 0,
      cutoff: R(r, 500, 900), keytrack: 0.5, reso: R(r, 0.15, 0.32), envAmt: R(r, 800, 1800) * bright(c), fA: 0.001,
      fD: R(r, 0.12, 0.3), fS: 0, aA: 0.002, aD: R(r, 0.25, 0.5), aS: R(r, 0.2, 0.4), aR: 0.15, drift: R(r, 1, 3), drive: R(r, 0.1, 0.25),
      pwmRate: R(r, 0.1, 0.3), pwmDepth: 0.06, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: 0, noise: 0,
    }),
  },
  voxFormant: {
    id: 'voxFormant', label: 'Vox Formant', category: 'melodic', algo: 'formant', poly: 2, bright: 0.4, sustained: true,
    patch: (r, c) => ({
      flavor: 0, vowelA: r.int(0, 4), vowelB: r.int(0, 4), morphRate: R(r, 0.1, 0.4), saw: 0.7, pulse: 0.3, q: R(r, 6, 10),
      wobble: 2 + c.tape * 3, breath: R(r, 0.03, 0.08), detune: 0, aA: R(r, 0.05, 0.15), aD: 0.4, aS: 0.85, aR: R(r, 0.25, 0.5), drift: 2,
      vibRate: R(r, 4.5, 5.5), vibDepth: R(r, 6, 12),
    }),
  },
  // ── Bass ────────────────────────────────────────────────────────────────
  submarine: {
    id: 'submarine', label: 'Submarine', category: 'bass', algo: 'subtractive', poly: 1, bright: 0.15, sustained: true,
    patch: (r) => ({
      saw: 0, tri: R(r, 0.3, 0.5), pulse: 0, sine: 0.85, pw: 0.5, detune: 0, sub: 0, cutoff: R(r, 320, 600), keytrack: 0.3, reso: 0.05,
      envAmt: R(r, 100, 300), fA: 0.005, fD: 0.3, fS: 0.5, aA: 0.004, aD: 0.4, aS: 0.9, aR: R(r, 0.08, 0.16), drift: 0.4,
      drive: R(r, 0.18, 0.32), pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: R(r, 0, 40), noise: 0,
    }),
  },
  velvetBass: {
    id: 'velvetBass', label: 'Velvet Bass', category: 'bass', algo: 'subtractive', poly: 1, bright: 0.3, sustained: true,
    patch: (r) => ({
      saw: R(r, 0.4, 0.6), tri: 0.3, pulse: 0, sine: 0, pw: 0.5, detune: 0.8, sub: R(r, 0.35, 0.5), cutoff: R(r, 240, 420), keytrack: 0.4,
      reso: R(r, 0.1, 0.25), envAmt: R(r, 400, 900), fA: 0.003, fD: R(r, 0.15, 0.35), fS: 0.25, aA: 0.004, aD: 0.5, aS: 0.85,
      aR: R(r, 0.08, 0.15), drift: 0.6, drive: R(r, 0.2, 0.35), pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: R(r, 0, 50), noise: 0,
    }),
  },
  dubVessel: {
    id: 'dubVessel', label: 'Dub Vessel', category: 'bass', algo: 'subtractive', poly: 1, bright: 0.15, sustained: true,
    patch: (r) => ({
      saw: R(r, 0, 0.1), tri: R(r, 0.2, 0.35), pulse: 0, sine: 1, pw: 0.5, detune: 0, sub: 0, cutoff: R(r, 200, 340), keytrack: 0.3,
      reso: R(r, 0.15, 0.3), envAmt: R(r, 150, 350), fA: 0.01, fD: R(r, 0.2, 0.5), fS: 0.4, aA: 0.006, aD: 0.6, aS: 0.92,
      aR: R(r, 0.1, 0.2), drift: 0.3, drive: R(r, 0.22, 0.38), pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: R(r, 0, 30), noise: 0,
    }),
  },
  electricRoot: {
    id: 'electricRoot', label: 'Electric Root', category: 'bass', algo: 'karplus', poly: 1, bright: 0.25, sustained: false,
    patch: (r) => ({
      decay: R(r, 1.4, 3), brightness: R(r, 0.22, 0.42), pickPos: R(r, 0.15, 0.25), excite: R(r, 700, 1300), body: R(r, 0.1, 0.3),
      subMix: R(r, 0.25, 0.45), aR: 0.08,
    }),
  },
  motorikBass: {
    id: 'motorikBass', label: 'Motorik Bass', category: 'bass', algo: 'subtractive', poly: 1, bright: 0.35, sustained: false,
    patch: (r) => ({
      saw: R(r, 0.5, 0.7), tri: 0, pulse: R(r, 0.1, 0.3), sine: 0, pw: 0.4, detune: 0.8, sub: R(r, 0.25, 0.45), cutoff: R(r, 330, 620),
      keytrack: 0.4, reso: R(r, 0.18, 0.35), envAmt: R(r, 600, 1400), fA: 0.002, fD: R(r, 0.08, 0.18), fS: 0.15, aA: 0.003, aD: 0.3,
      aS: 0.7, aR: 0.06, drift: 0.5, drive: R(r, 0.2, 0.35), pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: 0, noise: 0,
    }),
  },
  undercurrent: {
    id: 'undercurrent', label: 'Undercurrent', category: 'bass', algo: 'subtractive', poly: 1, bright: 0.15, sustained: true,
    patch: (r) => ({
      saw: 0.05, tri: R(r, 0.5, 0.7), pulse: 0, sine: R(r, 0.5, 0.7), pw: 0.5, detune: 0.5, sub: 0, cutoff: R(r, 260, 420), keytrack: 0.3,
      reso: 0.08, envAmt: 0, fA: 0.5, fD: 1, fS: 1, aA: R(r, 0.3, 1), aD: 1, aS: 1, aR: R(r, 1, 2), drift: 0.4, drive: R(r, 0.15, 0.3),
      pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: R(r, 60, 200), noise: 0, lfoRate: R(r, 0.05, 0.15), lfoDepth: R(r, 0.15, 0.35),
    }),
  },
  // ── Textures ────────────────────────────────────────────────────────────
  haze: {
    id: 'haze', label: 'Haze', category: 'texture', algo: 'breath', poly: 6, bright: 0.3, sustained: true,
    patch: (r) => ({
      h2: 0.1, h3: 0.03, noise: R(r, 0.55, 0.8), noiseQ: R(r, 1.5, 4), chiff: 0, vibRate: 0, vibDepth: 0, vibDelay: 0,
      aA: R(r, 1.2, 3), aD: 1, aS: 0.9, aR: R(r, 2, 4), drift: 3, tone: R(r, 1800, 3500),
    }),
  },
  afterimage: {
    id: 'afterimage', label: 'Afterimage', category: 'texture', algo: 'additive', poly: 6, bright: 0.25, sustained: false,
    patch: (r) => ({
      n: 4, p1: 1, p2: R(r, 0.1, 0.25), p3: R(r, 0.03, 0.08), p4: 0.02, p5: 0, p6: 0, p7: 0, p8: 0, sub: 0, stretch: 0,
      decay: R(r, 1.5, 3), tilt: 1, aA: R(r, 0.02, 0.08), aS: 0, aR: R(r, 0.6, 1.2), hammer: 0, shimmerRate: R(r, 0.2, 0.5), shimmerDepth: 0.15, drift: 4,
    }),
  },
  particles: {
    id: 'particles', label: 'Particles', category: 'texture', algo: 'grain', poly: 12, bright: 0.5, sustained: false,
    patch: (r) => ({ grainMs: R(r, 18, 60), octave: R(r, 0.1, 0.3), fifth: R(r, 0, 0.12), shape: r.pick([0, 1]) }),
  },
  aether: {
    id: 'aether', label: 'Aether', category: 'texture', algo: 'additive', poly: 6, bright: 0.55, sustained: true,
    patch: (r) => ({
      n: 6, p1: 0.6, p2: 1, p3: R(r, 0.2, 0.5), p4: R(r, 0.3, 0.6), p5: 0, p6: R(r, 0.1, 0.25), p7: 0, p8: R(r, 0.05, 0.15), sub: 0,
      stretch: 0, decay: 40, tilt: 0, aA: R(r, 2, 5), aS: 1, aR: R(r, 2.5, 5), hammer: 0, shimmerRate: R(r, 0.08, 0.3), shimmerDepth: R(r, 0.2, 0.4), drift: 3,
    }),
  },
  magneticDust: {
    id: 'magneticDust', label: 'Magnetic Dust', category: 'texture', algo: 'noiseBed', poly: 1, bright: 0.3, sustained: true,
    patch: (r) => ({ hiss: R(r, 0.25, 0.55), crackleRate: R(r, 1, 6), crackle: R(r, 0.2, 0.5), lpf: R(r, 5000, 8500), hpf: R(r, 300, 800), motion: R(r, 0.05, 0.2) }),
  },
  driftwood: {
    id: 'driftwood', label: 'Driftwood', category: 'texture', algo: 'modal', poly: 6, bright: 0.25, sustained: false,
    patch: (r) => ({ ...BAR, r2: R(r, 2.6, 2.9), r3: R(r, 5.1, 5.7), decay: R(r, 2, 4), hardness: R(r, 0.1, 0.25), noise: R(r, 0.04, 0.1), tremRate: 0, tremDepth: 0, aR: 0.3 }),
  },
  vapor: {
    id: 'vapor', label: 'Vapor', category: 'texture', algo: 'subtractive', poly: 6, bright: 0.3, sustained: true,
    patch: (r, c) => ({
      saw: 0.1, tri: 0.6, pulse: 0, sine: 0.5, pw: 0.5, detune: 4 + c.detune * 5, sub: 0, cutoff: R(r, 900, 1600), keytrack: 0.4, reso: 0.1,
      envAmt: R(r, 400, 900), fA: 2, fD: 1, fS: 1, aA: 1.5, aD: 1, aS: 1, aR: R(r, 0.12, 0.25), drift: 4, drive: 0.1, reverseEnv: 1,
      pwmRate: 0, pwmDepth: 0, vibRate: 0, vibDepth: 0, vibDelay: 0, glide: 0, noise: 0,
    }),
  },
  refraction: {
    id: 'refraction', label: 'Refraction', category: 'texture', algo: 'additive', poly: 6, bright: 0.5, sustained: false,
    patch: (r) => ({
      n: 6, p1: 1, p2: 0.15, p3: R(r, 0.2, 0.35), p4: 0.05, p5: R(r, 0.08, 0.15), p6: 0.03, p7: 0, p8: 0, sub: 0, stretch: R(r, 0.0008, 0.0015),
      decay: R(r, 2.5, 4.5), tilt: 1.4, aA: R(r, 0.05, 0.2), aS: 0, aR: 1, hammer: 0, shimmerRate: R(r, 0.3, 0.8), shimmerDepth: 0.2, drift: 5,
    }),
  },
  residue: {
    id: 'residue', label: 'Residue', category: 'texture', algo: 'karplus', poly: 4, bright: 0.25, sustained: false,
    patch: (r) => ({ decay: R(r, 1, 2.2), brightness: R(r, 0.2, 0.35), pickPos: 0.2, excite: R(r, 1200, 2200), body: 0.2, subMix: 0, aR: 0.2 }),
  },
};

// ── Percussion kits ─────────────────────────────────────────────────────────

export interface KitDef { id: string; label: string; build: (r: Rng) => DrumPiece[] }

const piece = (type: DrumPiece['type'], params: Record<string, number>, pan = 0, gain = 1): DrumPiece => ({ type, params, pan, gain });

export const KITS: Record<string, KitDef> = {
  softCircuit: {
    id: 'softCircuit', label: 'Soft Circuit', build: (r) => [
      piece('kick', { f0: R(r, 48, 58), sweep: R(r, 35, 70), pitchDecay: R(r, 0.03, 0.055), decay: R(r, 0.25, 0.42), click: R(r, 0.02, 0.06), tone: 0.15 }),
      piece('snare', { f0: R(r, 175, 220), decay: R(r, 0.12, 0.2), noise: R(r, 0.45, 0.65), bp: R(r, 1500, 2800), tone: 0.4 }, R(r, -0.08, 0.08)),
      piece('hat', { bp: R(r, 6000, 8000), q: 1.1, decay: R(r, 0.03, 0.06), lp: 10000 }, R(r, 0.15, 0.3), 0.8),
      piece('rim', { f0: R(r, 800, 1200), decay: 0.035, noise: 0.2 }, R(r, -0.3, -0.1), 0.8),
    ],
  },
  dustKit: {
    id: 'dustKit', label: 'Dust Kit', build: (r) => [
      piece('kick', { f0: R(r, 46, 56), sweep: R(r, 25, 45), pitchDecay: 0.04, decay: R(r, 0.18, 0.3), click: 0.02, tone: 0.1, lp: 900 }),
      piece('snare', { f0: R(r, 160, 200), decay: R(r, 0.12, 0.18), noise: 0.6, bp: R(r, 1200, 2200), tone: 0.3, lp: 4500 }, 0.05),
      piece('shaker', { bp: R(r, 4000, 6000), q: 1.4, decay: R(r, 0.04, 0.07), attack: 0.006, lp: 8000 }, R(r, 0.2, 0.35), 0.75),
      piece('brush', { bp: R(r, 2500, 4000), q: 0.8, decay: R(r, 0.12, 0.2), attack: R(r, 0.01, 0.02), lp: 6000 }, R(r, -0.3, -0.15), 0.7),
    ],
  },
  woodStone: {
    id: 'woodStone', label: 'Wood & Stone', build: (r) => [
      piece('wood', { f0: R(r, 420, 900), r2: R(r, 2.3, 2.6), r3: R(r, 3.8, 4.4), decay: R(r, 0.07, 0.14), hardness: R(r, 0.3, 0.5) }, R(r, -0.35, -0.15)),
      piece('tom', { f0: R(r, 110, 200), drop: R(r, 0.05, 0.15), decay: R(r, 0.18, 0.35), hardness: 0.3 }, R(r, 0.1, 0.25)),
      piece('shaker', { bp: R(r, 4500, 6500), q: 1.2, decay: 0.05, attack: 0.004, lp: 9000 }, R(r, 0.25, 0.4), 0.7),
      piece('click', { f0: R(r, 1800, 3200), decay: R(r, 0.003, 0.006) }, R(r, -0.4, 0.4), 0.6),
    ],
  },
  microclick: {
    id: 'microclick', label: 'Microclick', build: (r) => [
      piece('click', { f0: R(r, 2200, 4200), decay: R(r, 0.0025, 0.005) }, R(r, -0.35, -0.1), 0.8),
      piece('tick', { hp: R(r, 3000, 5000), decay: R(r, 0.004, 0.008) }, R(r, 0.1, 0.35), 0.7),
      piece('wood', { f0: R(r, 1400, 2400), r2: 2.4, r3: 4.1, decay: R(r, 0.025, 0.05), hardness: 0.35 }, R(r, -0.2, 0.2), 0.7),
      piece('kick', { f0: R(r, 50, 60), sweep: 15, pitchDecay: 0.03, decay: R(r, 0.12, 0.2), click: 0.01, tone: 0, lp: 400 }, 0, 0.7),
    ],
  },
  brushwork: {
    id: 'brushwork', label: 'Brushwork', build: (r) => [
      piece('brush', { bp: R(r, 2200, 3600), q: 0.7, decay: R(r, 0.18, 0.3), attack: R(r, 0.015, 0.03), lp: 6500 }, R(r, -0.2, 0)),
      piece('snare', { f0: R(r, 170, 210), decay: 0.12, noise: 0.75, bp: 1800, tone: 0.15, lp: 5000 }, 0.05, 0.75),
      piece('shaker', { bp: R(r, 3500, 5000), q: 1, decay: 0.06, attack: 0.008, lp: 7000 }, R(r, 0.2, 0.35), 0.7),
    ],
  },
  motorikKit: {
    id: 'motorikKit', label: 'Motorik Kit', build: (r) => [
      piece('kick', { f0: R(r, 50, 58), sweep: R(r, 40, 60), pitchDecay: 0.035, decay: R(r, 0.2, 0.3), click: 0.04, tone: 0.1 }),
      piece('snare', { f0: R(r, 185, 215), decay: R(r, 0.1, 0.16), noise: 0.55, bp: R(r, 1800, 3000), tone: 0.35, lp: 7000 }, 0.04),
      piece('hat', { bp: R(r, 6500, 8500), q: 1.2, decay: R(r, 0.025, 0.045), lp: 10500 }, R(r, 0.15, 0.28), 0.75),
      piece('tom', { f0: R(r, 120, 170), drop: 0.1, decay: 0.25, hardness: 0.3 }, -0.2, 0.7),
    ],
  },
  dubKit: {
    id: 'dubKit', label: 'Dub Kit', build: (r) => [
      piece('kick', { f0: R(r, 42, 50), sweep: R(r, 30, 55), pitchDecay: R(r, 0.04, 0.07), decay: R(r, 0.38, 0.55), click: 0.02, tone: 0.1, lp: 1200 }),
      piece('rim', { f0: R(r, 1000, 1600), decay: R(r, 0.03, 0.05), noise: 0.25 }, R(r, -0.12, 0.12)),
      piece('hat', { bp: R(r, 5500, 7500), q: 1, decay: R(r, 0.04, 0.08), lp: 9000 }, R(r, 0.2, 0.35), 0.7),
      piece('click', { f0: R(r, 1500, 2500), decay: 0.006 }, R(r, -0.35, -0.2), 0.6),
    ],
  },
  foundObjects: {
    id: 'foundObjects', label: 'Found Objects', build: (r) => [
      piece('object', { f0: R(r, 300, 700), r2: R(r, 1.6, 2.3), r3: R(r, 2.6, 3.9), r4: R(r, 4.2, 6.1), decay: R(r, 0.08, 0.25), hardness: R(r, 0.25, 0.5) }, R(r, -0.4, -0.15)),
      piece('object', { f0: R(r, 700, 1500), r2: R(r, 1.4, 2.1), r3: R(r, 2.9, 3.7), r4: R(r, 5, 7), decay: R(r, 0.05, 0.15), hardness: R(r, 0.3, 0.5) }, R(r, 0.15, 0.4)),
      piece('shaker', { bp: R(r, 3000, 5000), q: 0.9, decay: 0.07, attack: 0.01, lp: 7000 }, R(r, -0.1, 0.1), 0.7),
      piece('tom', { f0: R(r, 90, 160), drop: 0.08, decay: 0.3, hardness: 0.2 }, 0, 0.8),
    ],
  },
  softMachinery: {
    id: 'softMachinery', label: 'Soft Machinery', build: (r) => [
      piece('tick', { hp: R(r, 2000, 3500), decay: R(r, 0.006, 0.012) }, R(r, -0.3, -0.1), 0.75),
      piece('click', { f0: R(r, 900, 1600), decay: 0.008 }, R(r, 0.1, 0.3), 0.7),
      piece('tom', { f0: R(r, 70, 110), drop: 0.05, decay: R(r, 0.15, 0.25), hardness: 0.2 }, 0, 0.85),
      piece('hat', { bp: R(r, 5000, 7000), q: 0.9, decay: R(r, 0.05, 0.09), lp: 8500 }, R(r, 0.2, 0.3), 0.6),
    ],
  },
};
