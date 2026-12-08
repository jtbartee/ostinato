/** Quiet, evocative composition titles (seeded). Never the focus; a label for a work. */
import type { Rng } from './rng.ts';
import type { MusicalDNA } from './types.ts';

const ADJ = ['Slow', 'Pale', 'Lantern', 'Hollow', 'Amber', 'Quiet', 'Sunken', 'Mossy', 'Distant', 'Velvet', 'Low', 'Late',
  'Glass', 'Salt', 'Paper', 'Soft', 'Drifting', 'Warm', 'Tidal', 'Fading', 'Copper', 'Green', 'Woollen', 'Clouded', 'Brass'];
const NOUN = ['Weather', 'Orchard', 'Shoreline', 'Antenna', 'Meadow', 'Lagoon', 'Signal', 'Harbour', 'Pylon', 'Fern', 'Static',
  'Reservoir', 'Lantern', 'Current', 'Ridge', 'Window', 'Valley', 'Moth', 'Archive', 'Garden', 'Delta', 'Horizon', 'Kiln', 'Reed',
  'Satellite', 'Tide', 'Canopy', 'Ember', 'Marsh', 'Mirror', 'Cistern', 'Lighthouse', 'Pollen', 'Glacier', 'Hum'];
const PLACE = ['the Lake', 'the Long Road', 'Saltmarsh', 'the Upper Field', 'the Quiet Hours', 'the Reed Beds', 'Low Water',
  'the Old Station', 'the Northern Slope', 'Evening', 'the Shallows', 'the Far Bank'];
const GERUND = ['Drifting', 'Counting', 'Folding', 'Listening', 'Breathing', 'Turning', 'Waiting', 'Rowing', 'Dreaming', 'Circling'];

export function generateTitle(r: Rng, dna: MusicalDNA): string {
  const form = r.weighted([
    ['adjNoun', 4], ['nounOfPlace', 2], ['nounNoun', 2], ['gerund', 1.5], ['study', dna.repetition.strategy === 'phase-shift' ? 1.5 : 0.6],
  ] as const);
  switch (form) {
    case 'adjNoun': return `${r.pick(ADJ)} ${r.pick(NOUN)}`;
    case 'nounOfPlace': return `${r.pick(NOUN)} Over ${r.pick(PLACE)}`;
    case 'nounNoun': { const a = r.pick(NOUN); let b = r.pick(NOUN); if (b === a) b = r.pick(NOUN); return `${a} ${b}`; }
    case 'gerund': return `${r.pick(GERUND)} ${r.pick(NOUN)}s`;
    case 'study': return `Study for ${r.pick(NOUN)} and ${r.pick(NOUN)}`;
  }
}
