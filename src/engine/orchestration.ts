/**
 * Instrument selection and orchestration.
 *
 * The orchestra serves the composition: the motif type decides who carries the
 * primary idea; the groove decides whether there is a kit at all; register and
 * spectral occupancy are checked before any instrument is added, so roles are not
 * duplicated in the same band. Count, families, roles, registers, spatial
 * placement, sends, inserts and EQ are all decided here, deterministically.
 */
import type { SeedStreams, Rng } from './rng.ts';
import { blendWeights, ECOSYSTEMS, type Weights } from './ecosystems.ts';
import { FAMILIES, KITS, type Category, type FamilyDef, type PatchContext } from './families.ts';
import type { EcosystemId, InstrumentSpec, MusicalDNA, Role, StemGroup } from './types.ts';
import { midiToFreqExact } from './theory/pitch.ts';

const ROLE_MIX: Record<Role, number> = {
  motif: 0, bass: -1, rhythmAnchor: -3.5, chordGesture: -4, harmony: -5, counter: -4.5, response: -5,
  rhythmSecondary: -8, accent: -7, texture: -11, atmosphere: -13,
};
const ROLE_GROUP: Record<Role, StemGroup> = {
  motif: 'motif', bass: 'bass', rhythmAnchor: 'percussion', rhythmSecondary: 'percussion', accent: 'percussion',
  chordGesture: 'harmony', harmony: 'harmony', counter: 'melodic', response: 'melodic', texture: 'texture', atmosphere: 'texture',
};

interface Draft { family: string; role: Role; register: [number, number]; derivedFrom?: number; kit?: string }

function overlap(a: [number, number], b: [number, number]): number {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

function pickFamily(r: Rng, weights: Weights<string>, exclude: string[], allowed?: (f: FamilyDef) => boolean): string | null {
  const entries = Object.keys(weights).sort()
    .filter((k) => !exclude.includes(k) && FAMILIES[k] && (!allowed || allowed(FAMILIES[k])))
    .map((k) => [k, weights[k] ?? 0] as const);
  if (!entries.length || entries.every(([, w]) => w <= 0)) return null;
  return r.weighted(entries);
}

export function orchestrate(dna: MusicalDNA, streams: SeedStreams): InstrumentSpec[] {
  const r = streams.get('instruments');
  const ecoW = (Object.keys(dna.ecosystems) as EcosystemId[]).sort().map((e) => [ECOSYSTEMS[e], dna.ecosystems[e] ?? 0] as const);
  const fam = (cat: keyof (typeof ECOSYSTEMS)['dub']['families']) =>
    blendWeights<string>(ecoW.map(([p, w]) => [p.families[cat], w]));
  const W = { harmony: fam('harmony'), melodic: fam('melodic'), bass: fam('bass'), perc: fam('perc'), texture: fam('texture') };
  const drafts: Draft[] = [];
  const used = () => drafts.map((d) => d.family);
  const target = 3 + Math.round(dna.arrangementComplexity * 4 + dna.atmosphericDensity * 1.5);
  const reg = dna.motif.register;
  const motifReg: [number, number] = reg === 'high' ? [67, 91] : reg === 'low' ? [52, 76] : [60, 84];

  // 1. Primary motif carrier.
  const kind = dna.motif.kind;
  let carrier: Draft;
  if (kind === 'bassFigure') {
    const prefer: Weights<string> = { ...W.bass, motorikBass: (W.bass.motorikBass ?? 0) + 1, velvetBass: (W.bass.velvetBass ?? 0) + 0.5, electricRoot: (W.bass.electricRoot ?? 0) + 0.5 };
    prefer.undercurrent = 0;
    carrier = { family: pickFamily(r, prefer, []) ?? 'velvetBass', role: 'bass', register: [31, 55] };
  } else if (kind === 'chordGesture') {
    const prefer: Weights<string> = { ...W.harmony, electricDreams: (W.harmony.electricDreams ?? 0) + 1, velvetKeys: (W.harmony.velvetKeys ?? 0) + 0.5 };
    carrier = { family: pickFamily(r, prefer, [], (f) => f.category === 'harmony') ?? 'electricDreams', role: 'chordGesture', register: [55, 81] };
  } else if (kind === 'arpeggio') {
    const pool: Weights<string> = { ...W.melodic, resonantWood: (W.harmony.resonantWood ?? 0) * 0.8, electricDreams: (W.harmony.electricDreams ?? 0) * 0.5 };
    for (const k of ['breathFlute', 'liquidLead', 'voxFormant', 'softLead', 'tapeLead']) pool[k] = (pool[k] ?? 0) * 0.15;
    pool.subduedArp = (pool.subduedArp ?? 0) + 1;
    carrier = { family: pickFamily(r, pool, []) ?? 'subduedArp', role: 'motif', register: [55, 84] };
  } else if (kind === 'textural') {
    const pool: Weights<string> = { glassBloom: 2, driftwood: 1.5, warmMallet: 1.5, breathFlute: 1, resonantPluck: 1, fmMelody: 1 };
    carrier = { family: pickFamily(r, pool, []) ?? 'glassBloom', role: 'motif', register: motifReg };
  } else {
    const pool: Weights<string> = { ...W.melodic };
    if (r.chance(0.22)) { pool.electricDreams = 1.5; pool.resonantWood = 1; pool.velvetKeys = 0.8; }
    carrier = { family: pickFamily(r, pool, []) ?? 'softLead', role: 'motif', register: motifReg };
  }
  drafts.push(carrier);
  const carrierIdx = 0;

  // 2. Bass foundation.
  if (carrier.role !== 'bass') {
    const pBass = dna.grooveFamily === 'beatless' ? 0.6 : 0.92;
    if (r.chance(pBass)) {
      const bw: Weights<string> = { ...W.bass };
      if (dna.grooveFamily === 'beatless') {
        bw.undercurrent = (bw.undercurrent ?? 0) + 2;
        bw.motorikBass = (bw.motorikBass ?? 0) * 0.1;
        bw.electricRoot = (bw.electricRoot ?? 0) * 0.5;
      }
      if (dna.grooveFamily === 'motorik') bw.motorikBass = (bw.motorikBass ?? 0) + 2;
      if (dna.grooveFamily !== 'beatless') bw.undercurrent = (bw.undercurrent ?? 0) * (dna.grooveFamily === 'motorik' ? 0.15 : 0.4);
      drafts.push({ family: pickFamily(r, bw, []) ?? 'submarine', role: 'bass', register: [28, 52] });
    }
  }

  // 3. Percussion.
  const kitW = W.perc;
  const kitPick = (exclude: string[]) => {
    const keys = Object.keys(kitW).sort().filter((k) => !exclude.includes(k) && KITS[k]);
    return keys.length ? r.weighted(keys.map((k) => [k, kitW[k] ?? 0] as const)) : null;
  };
  if (dna.grooveFamily !== 'beatless') {
    const k1 = kitPick([]) ?? 'softCircuit';
    drafts.push({ family: 'kit', kit: k1, role: 'rhythmAnchor', register: [0, 127] });
    if (dna.rhythmicDensity > 0.5 && drafts.length < target && r.chance(0.6)) {
      const comp: Weights<string> = { microclick: 2, woodStone: 2, brushwork: 1.2, foundObjects: 1.5, softMachinery: 1 };
      const keys = Object.keys(comp).sort().filter((k) => k !== k1);
      const k2 = r.weighted(keys.map((k) => [k, (comp[k] ?? 0) + (kitW[k] ?? 0)] as const));
      drafts.push({ family: 'kit', kit: k2, role: 'rhythmSecondary', register: [0, 127] });
    }
  } else if (r.chance(0.3)) {
    drafts.push({ family: 'kit', kit: r.pick(['microclick', 'brushwork', 'woodStone']), role: 'accent', register: [0, 127] });
  }

  const hasBass = drafts.some((d) => d.role === 'bass');
  // 4. Harmonic bed.
  const carrierIsHarmony = FAMILIES[carrier.family]?.category === 'harmony';
  if (!carrierIsHarmony || carrier.role === 'motif') {
    const p = 0.55 + dna.harmonic.complexity * 0.3 + dna.atmosphericDensity * 0.15;
    if (r.chance(Math.min(0.95, p))) {
      const f = pickFamily(r, W.harmony, used(), (x) => x.category === 'harmony') ?? 'analogClouds';
      drafts.push({ family: f, role: 'harmony', register: hasBass ? [50, 79] : [43, 76] });
    }
  }

  // 5. Counter-melody or response.
  if (drafts.length < target && (dna.arrangementComplexity > 0.4 || kind === 'callResponse') && carrier.role !== 'chordGesture') {
    const role: Role = kind === 'callResponse' || dna.repetition.strategy === 'call-response' ? 'response' : 'counter';
    const f = pickFamily(r, W.melodic, used(), (x) => x.category === 'melodic' && x.id !== 'subduedArp');
    if (f) {
      const below = carrier.register[0] >= 60 && r.chance(0.6);
      const register: [number, number] = below ? [50, 74] : [Math.min(carrier.register[0] + 5, 72), Math.min(carrier.register[1] + 7, 96)];
      drafts.push({ family: f, role, register });
    }
  }

  // 6. A second harmonic colour (comping instrument) for denser arrangements.
  if (drafts.length < target - 1 && dna.arrangementComplexity > 0.55 && r.chance(0.5)) {
    const f = pickFamily(r, W.harmony, used(), (x) => x.category === 'harmony');
    if (f) {
      const bed = drafts.find((d) => d.role === 'harmony');
      const reg: [number, number] = bed && overlap(bed.register, [55, 81]) > 18 && FAMILIES[bed.family].sustained === FAMILIES[f].sustained
        ? [62, 88] : [55, 81];
      drafts.push({ family: f, role: 'chordGesture', register: reg });
    }
  }

  // 7. Textures, frequently derived from the motif itself (shared sonic ancestry).
  const nTex = Math.max(0, Math.min(3, Math.round(dna.atmosphericDensity * 2.6 + r.bi() * 0.8), target - drafts.length + 1));
  const texRegister: Record<string, [number, number]> = {
    haze: [55, 84], aether: [72, 100], particles: [72, 98], vapor: [55, 84], magneticDust: [0, 127], driftwood: [45, 74],
    afterimage: [carrier.register[0] + 12, carrier.register[1] + 12], refraction: [64, 93], residue: [carrier.register[0], carrier.register[1]],
  };
  for (let i = 0; i < nTex; i++) {
    const f = pickFamily(r, W.texture, used(), (x) => x.category === 'texture');
    if (!f) break;
    const regn = texRegister[f] ?? [60, 88];
    // Spectral occupancy: don't stack two sustained layers in the same band.
    const clash = drafts.filter((d) => FAMILIES[d.family]?.sustained && FAMILIES[f].sustained && overlap(d.register, regn) > 20 && d.role !== 'motif');
    if (clash.length >= 2) continue;
    const derived = ['afterimage', 'particles', 'refraction', 'residue'].includes(f) ? carrierIdx : undefined;
    drafts.push({ family: f, role: f === 'haze' || f === 'aether' || f === 'magneticDust' ? 'atmosphere' : 'texture', register: regn, derivedFrom: derived });
  }

  return drafts.map((d, i) => finalise(d, i, dna, streams, drafts));
}

function finalise(d: Draft, index: number, dna: MusicalDNA, streams: SeedStreams, all: Draft[]): InstrumentSpec {
  const r = streams.get('synthesis', `${index}:${d.family}:${d.kit ?? ''}`);
  const sp = streams.get('spatial', `${index}`);
  const fx = streams.get('effects', `${index}`);
  const ctx: PatchContext = {
    warmth: dna.mood.warmth, brightness: dna.mood.brightness, detune: dna.production.detune, tape: dna.production.tape,
    psychedelia: dna.psychedelicModulation, tempo: dna.tempo, dust: dna.mood.dust,
  };
  const isKit = d.family === 'kit';
  const def = isKit ? null : FAMILIES[d.family];
  const kit = isKit ? KITS[d.kit!] : null;
  const role = d.role;
  const depth = dna.spatialDepth;
  const dub = dna.grooveFamily === 'dub' ? 1 : 0;

  // Spatial placement by role, varied by seed.
  let pan = 0, width = 0.6, distance = 0.4;
  switch (role) {
    case 'bass': pan = 0; width = 0; distance = 0.1; break;
    case 'motif': pan = sp.range(-0.2, 0.2); width = 0.35; distance = sp.range(0.25, 0.5); break;
    case 'counter': case 'response': {
      const m = all[0];
      pan = (m && m.role === 'motif' ? -1 : sp.chance(0.5) ? -1 : 1) * sp.range(0.25, 0.5); width = 0.3; distance = sp.range(0.4, 0.6); break;
    }
    case 'harmony': pan = sp.range(-0.08, 0.08); width = sp.range(0.7, 1); distance = sp.range(0.45, 0.65); break;
    case 'chordGesture': pan = sp.range(-0.3, 0.3); width = 0.6; distance = sp.range(0.35, 0.55); break;
    case 'rhythmAnchor': pan = 0; width = 0.7; distance = sp.range(0.15, 0.3); break;
    case 'rhythmSecondary': case 'accent': pan = sp.range(-0.3, 0.3); width = 0.9; distance = sp.range(0.3, 0.55); break;
    case 'texture': pan = sp.range(-0.45, 0.45); width = 1; distance = sp.range(0.65, 0.9); break;
    case 'atmosphere': pan = 0; width = 1; distance = sp.range(0.75, 0.95); break;
  }
  const sends = {
    delay: role === 'bass' ? 0.02 + dub * 0.05 : role === 'rhythmAnchor' ? 0.03 + dub * 0.12
      : Math.min(0.6, fx.range(0.06, 0.22) * (1 + dub * 1.2 + dna.psychedelicModulation * 0.5)),
    near: role === 'bass' ? 0.04 : Math.min(0.5, 0.08 + (1 - distance) * 0.12 + fx.range(0, 0.06)),
    far: role === 'bass' ? 0 : Math.min(0.7, distance * (0.15 + depth * 0.45) * fx.range(0.75, 1.15)),
  };

  const tape = dna.production.tape;
  const psy = dna.psychedelicModulation;
  const cat: Category | 'perc' = def?.category ?? 'perc';
  const inserts = {
    chorus: (cat === 'harmony' && def!.sustained) || d.family === 'electricDreams' ? fx.range(0.15, 0.5) * (0.5 + psy) : cat === 'melodic' && fx.chance(psy * 0.5) ? fx.range(0.1, 0.3) : 0,
    phaser: (d.family === 'solarOrgan' || d.family === 'liquidLead' || d.family === 'analogClouds') && fx.chance(0.25 + psy * 0.4) ? fx.range(0.2, 0.5) : 0,
    tape: cat === 'bass' ? tape * 0.15 : cat === 'perc' ? 0 : tape * fx.range(0.5, 1),
    autopan: role === 'texture' || role === 'atmosphere' || (role === 'chordGesture' && fx.chance(psy)) ? fx.range(0.15, 0.45) * (0.4 + psy) : 0,
    drive: Math.min(0.6, dna.production.saturation * (cat === 'bass' ? 0.6 : cat === 'perc' ? 0.3 : 0.4)),
  };

  const bright = def?.bright ?? 0.4;
  const lowNote = d.register[0];
  const lowHz = midiToFreqExact(lowNote);
  const hasBass = all.some((x) => x.role === 'bass');
  let hpf: number;
  if (role === 'bass') hpf = 30;
  else if (isKit) hpf = 30;
  else if (role === 'harmony' || role === 'chordGesture') hpf = hasBass ? Math.max(120, lowHz * 0.7) : Math.max(55, lowHz * 0.6);
  else if (role === 'texture' || role === 'atmosphere') hpf = Math.max(180, lowHz * 0.8);
  else hpf = Math.max(90, lowHz * 0.6);
  const eq = {
    hpf: Math.round(hpf),
    lpf: role === 'texture' || role === 'atmosphere' ? 9000 + dna.production.air * 4000 : role === 'bass' ? 6000 : 16000,
    lowShelfDb: (role === 'harmony' || role === 'chordGesture') && hasBass ? -1.5 : 0,
    presenceDb: bright > 0.5 ? -2 : bright > 0.4 ? -1 : 0,
    airDb: d.family === 'aether' || d.family === 'glassBloom' ? dna.production.air * 1.5 : 0,
  };

  const hz = streams.get('humanize', `${index}`);
  const dubLag = dna.grooveFamily === 'dub' || dna.grooveFamily === 'downtempo' ? 1 : 0;
  const humanize = {
    feelMs: role === 'bass' ? hz.range(0, 3) + dubLag * 3 : role === 'rhythmAnchor' ? 0 : role === 'rhythmSecondary' ? hz.range(-2, 4) + dubLag * 2 : hz.range(0, 4),
    jitterMs: role === 'rhythmAnchor' ? 1 : role === 'bass' ? hz.range(2, 4) : role === 'harmony' ? hz.range(4, 9) : hz.range(3, 8),
    velJitter: role === 'rhythmAnchor' ? 0.05 : hz.range(0.06, 0.12),
  };

  const patch = def ? def.patch(r, ctx) : {};
  const poly = def?.poly ?? 8;
  return {
    id: `i${index}`,
    index,
    family: isKit ? kit!.id : def!.id,
    label: isKit ? kit!.label : def!.label,
    algo: isKit ? 'drum' : def!.algo,
    role,
    group: ROLE_GROUP[role] === 'motif' && index !== 0 ? 'melodic' : index === 0 && role !== 'bass' ? 'motif' : ROLE_GROUP[role],
    register: d.register,
    poly,
    patch,
    kit: kit ? kit.build(r) : undefined,
    pan: Math.round(pan * 1000) / 1000,
    width: Math.round(width * 1000) / 1000,
    distance: Math.round(distance * 1000) / 1000,
    sends, inserts, eq, humanize,
    mixOffset: ROLE_MIX[role],
    gainDb: 0,
    priority: index === 0 ? 1 : role === 'bass' ? 0.9 : role === 'rhythmAnchor' ? 0.8 : role === 'harmony' ? 0.6 : 0.4,
    derivedFrom: d.derivedFrom !== undefined ? `i${d.derivedFrom}` : undefined,
  };
}
