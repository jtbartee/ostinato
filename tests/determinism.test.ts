import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { compose } from '../src/engine/compose.ts';
import { Rng, SeedStreams, normalizeSeed } from '../src/engine/rng.ts';
import type { Settings } from '../src/engine/types.ts';

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const base: Settings = { root: 7, scale: 'auto', durationSec: 240, character: 'unrestricted', seed: 'TEST-0001' };

describe('determinism', () => {
  it('same seed + settings → identical composition', () => {
    expect(hash(compose(base))).toBe(hash(compose({ ...base })));
  });
  it('seed normalisation (case, whitespace) does not change the piece', () => {
    expect(hash(compose({ ...base, seed: ' test-0001 ' }))).toBe(hash(compose(base)));
    expect(normalizeSeed(' ab cd ')).toBe('AB-CD');
  });
  it('different seeds give different pieces', () => {
    const a = compose(base), b = compose({ ...base, seed: 'TEST-0002' });
    expect(hash(a.events)).not.toBe(hash(b.events));
  });
  it('named streams are independent and reproducible', () => {
    const s = new SeedStreams('X');
    const a1 = s.get('harmony').next(), a2 = new SeedStreams('X').get('harmony').next();
    expect(a1).toBe(a2);
    expect(s.get('harmony').next()).not.toBe(s.get('motif').next());
  });
  it('the PRNG is stable across releases (golden values)', () => {
    const r = new Rng('golden');
    const v = [r.uint32(), r.uint32(), r.uint32()];
    // Snapshot: changing these values breaks reproducibility of every existing seed.
    expect(v).toMatchSnapshot();
  });
  it('engine code never calls Math.random (except fresh-seed fallback)', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    const files = [...walk('src/engine'), ...walk('src/synth'), ...walk('src/dsp'), ...walk('src/render'), ...walk('src/master')].filter((f) => f.endsWith('.ts'));
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const hits = src.split('\n').filter((l) => l.includes('Math.random') && !l.trim().startsWith('//') && !l.trim().startsWith('*'));
      if (f.endsWith('rng.ts')) expect(hits.length).toBeLessThanOrEqual(1);
      else expect(hits, f).toEqual([]);
    }
  });
});
