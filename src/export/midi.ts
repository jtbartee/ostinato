/**
 * Standard MIDI File (format 1) export of the composition's note events.
 *
 * One conductor track (tempo, meter, title) and one track per instrument.
 * Timing is the composition's own tick grid (PPQ 960) including humanisation
 * offsets, so the MIDI matches the rendered performance (the 50 ms audio lead-in
 * is not included). Percussion uses channel 10 with a General MIDI mapping of the
 * synthesised piece types; pitched instruments get a nearby GM program as a hint.
 * Synthesis, effects and automation are not representable in MIDI.
 */
import { PPQ } from '../engine/version.ts';
import type { Composition, DrumPieceType } from '../engine/types.ts';

const GM_DRUM: Record<DrumPieceType, number> = {
  kick: 36, snare: 38, rim: 37, hat: 42, shaker: 70, click: 75, tom: 45, wood: 77, brush: 40, object: 56, tick: 76,
};
const GM_PROGRAM: Record<string, number> = {
  analogClouds: 89, electricDreams: 4, magneticChoir: 52, resonantWood: 12, velvetKeys: 4, solarOrgan: 16, glassBloom: 88,
  softLead: 80, roundPluck: 45, breathFlute: 73, resonantPluck: 25, warmMallet: 12, fmMelody: 98, tapeLead: 81, liquidLead: 80,
  subduedArp: 81, voxFormant: 85, submarine: 38, velvetBass: 38, dubVessel: 38, electricRoot: 33, motorikBass: 39, undercurrent: 38,
  haze: 94, afterimage: 88, particles: 98, aether: 91, magneticDust: 122, driftwood: 13, vapor: 95, refraction: 98, residue: 25,
};

function vlq(n: number): number[] {
  const out = [n & 0x7f];
  n >>= 7;
  while (n > 0) { out.unshift((n & 0x7f) | 0x80); n >>= 7; }
  return out;
}

function track(events: { t: number; bytes: number[] }[]): number[] {
  events.sort((a, b) => a.t - b.t || (a.bytes[0] & 0xf0) - (b.bytes[0] & 0xf0)); // note-offs (0x80) before note-ons at equal times
  const data: number[] = [];
  let last = 0;
  for (const e of events) { data.push(...vlq(Math.max(0, e.t - last)), ...e.bytes); last = Math.max(last, e.t); }
  data.push(0, 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, (data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...data];
}

const text = (type: number, s: string) => { const b = Array.from(new TextEncoder().encode(s)); return [0xff, type, ...vlq(b.length), ...b]; };

export function buildMidi(c: Composition): Uint8Array {
  const ticksPerSec = (c.tempo / 60) * PPQ;
  const tracks: number[][] = [];
  const usPerQ = Math.round(60_000_000 / c.tempo);
  const [num, den] = c.meter.label.split('/').map(Number);
  tracks.push(track([
    { t: 0, bytes: text(0x03, c.title) },
    { t: 0, bytes: [0xff, 0x51, 3, (usPerQ >> 16) & 255, (usPerQ >> 8) & 255, usPerQ & 255] },
    { t: 0, bytes: [0xff, 0x58, 4, num, Math.round(Math.log2(den)), 24, 8] },
    { t: 0, bytes: text(0x01, `OSTINATO ${c.engineVersion} — seed ${c.seed} — ${c.key.rootName} ${c.key.scaleName}`) },
  ]));
  let ch = 0;
  for (const inst of c.instruments) {
    const isDrum = inst.algo === 'drum';
    const channel = isDrum ? 9 : ch;
    if (!isDrum) { ch++; if (ch === 9) ch++; if (ch > 15) ch = 0; }
    const evs: { t: number; bytes: number[] }[] = [{ t: 0, bytes: text(0x03, `${inst.label} (${inst.role})`) }];
    if (!isDrum) evs.push({ t: 0, bytes: [0xc0 | channel, GM_PROGRAM[inst.family] ?? 0] });
    for (const e of c.events) {
      if (e.inst !== inst.index) continue;
      const on = Math.max(0, Math.round(e.tick + (e.offsetMs / 1000) * ticksPerSec));
      const off = Math.max(on + 1, Math.round(on + e.dur));
      const key = isDrum ? GM_DRUM[inst.kit?.[e.pitch]?.type ?? 'click'] : Math.max(0, Math.min(127, e.pitch));
      const vel = Math.max(1, Math.min(127, Math.round(e.vel * 127)));
      evs.push({ t: on, bytes: [0x90 | channel, key, vel] }, { t: isDrum ? on + Math.round(PPQ / 8) : off, bytes: [0x80 | channel, key, 0] });
    }
    tracks.push(track(evs));
  }
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (tracks.length >> 8) & 255, tracks.length & 255, (PPQ >> 8) & 255, PPQ & 255];
  const total = header.length + tracks.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  out.set(header, 0);
  let o = header.length;
  for (const t of tracks) { out.set(t, o); o += t.length; }
  return out;
}
