/**
 * Premaster storage between the analysis pass and the mastering pass.
 *
 * - MemorySpool: chunked Float32 storage (Node, tests, shorter pieces in browsers).
 * - OpfsSpool: Origin Private File System sync access handle (workers in Chrome and
 *   Safari 17+): disk-backed, so 30-minute premasters (~690 MB float) stay out of RAM.
 * - RerenderSource: no storage at all; re-renders the (deterministic) premaster.
 */
import { Renderer } from '../render/renderer.ts';
import type { Composition } from '../engine/types.ts';

export interface PremasterSource {
  readonly kind: 'memory' | 'opfs' | 'rerender';
  /** Sequential read of the next n frames. */
  read(L: Float32Array, R: Float32Array, n: number): void;
  rewind(): void;
  dispose(): void;
}

export interface PremasterSink {
  write(L: Float32Array, R: Float32Array, n: number): void;
  /** Finish writing and obtain a reader. */
  finish(): PremasterSource;
}

export class MemorySpool implements PremasterSink, PremasterSource {
  readonly kind = 'memory' as const;
  private chunks: Float32Array[] = [];
  private ci = 0; private co = 0;
  write(L: Float32Array, R: Float32Array, n: number): void {
    const c = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { c[2 * i] = L[i]; c[2 * i + 1] = R[i]; }
    this.chunks.push(c);
  }
  finish(): PremasterSource { this.rewind(); return this; }
  read(L: Float32Array, R: Float32Array, n: number): void {
    let i = 0;
    while (i < n) {
      const c = this.chunks[this.ci];
      if (!c) { L.fill(0, i, n); R.fill(0, i, n); return; }
      const avail = c.length / 2 - this.co;
      const take = Math.min(avail, n - i);
      for (let k = 0; k < take; k++) { L[i + k] = c[2 * (this.co + k)]; R[i + k] = c[2 * (this.co + k) + 1]; }
      i += take; this.co += take;
      if (this.co * 2 >= c.length) { this.ci++; this.co = 0; }
    }
  }
  rewind(): void { this.ci = 0; this.co = 0; }
  dispose(): void { this.chunks = []; }
}

/** Minimal typing for FileSystemSyncAccessHandle (worker-only API). */
interface SyncHandle {
  write(buf: ArrayBufferView, opts?: { at?: number }): number;
  read(buf: ArrayBufferView, opts?: { at?: number }): number;
  truncate(n: number): void;
  flush(): void;
  close(): void;
}

export class OpfsSpool implements PremasterSink, PremasterSource {
  readonly kind = 'opfs' as const;
  private h: SyncHandle;
  private wpos = 0; private rpos = 0;
  private buf = new Float32Array(0);
  private onDispose: () => Promise<void>;
  private constructor(h: SyncHandle, onDispose: () => Promise<void>) { this.h = h; this.onDispose = onDispose; }
  /** Returns null when OPFS sync handles are unavailable (main thread, old browsers, private mode). */
  static async create(name: string): Promise<OpfsSpool | null> {
    try {
      const nav = globalThis.navigator as Navigator & { storage?: StorageManager };
      if (!nav?.storage?.getDirectory) return null;
      const root = await nav.storage.getDirectory();
      const fh = await root.getFileHandle(name, { create: true }) as FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<SyncHandle> };
      if (!fh.createSyncAccessHandle) return null;
      const h = await fh.createSyncAccessHandle();
      h.truncate(0);
      return new OpfsSpool(h, async () => { try { await root.removeEntry(name); } catch { /* already gone */ } });
    } catch {
      return null;
    }
  }
  write(L: Float32Array, R: Float32Array, n: number): void {
    if (this.buf.length < n * 2) this.buf = new Float32Array(n * 2);
    const b = this.buf;
    for (let i = 0; i < n; i++) { b[2 * i] = L[i]; b[2 * i + 1] = R[i]; }
    const view = new Uint8Array(b.buffer, 0, n * 8);
    const w = this.h.write(view, { at: this.wpos });
    if (w !== n * 8) throw new Error('OPFS write failed (storage quota?)');
    this.wpos += n * 8;
  }
  finish(): PremasterSource { this.h.flush(); this.rewind(); return this; }
  read(L: Float32Array, R: Float32Array, n: number): void {
    if (this.buf.length < n * 2) this.buf = new Float32Array(n * 2);
    const b = this.buf;
    const view = new Uint8Array(b.buffer, 0, n * 8);
    const got = this.h.read(view, { at: this.rpos }) / 8;
    this.rpos += n * 8;
    for (let i = 0; i < n; i++) {
      if (i < got) { L[i] = b[2 * i]; R[i] = b[2 * i + 1]; } else { L[i] = 0; R[i] = 0; }
    }
  }
  rewind(): void { this.rpos = 0; }
  dispose(): void { try { this.h.close(); } catch { /* closed */ } void this.onDispose(); }
}

/** Storage-free source: re-renders the premaster (bit-identical, deterministic). */
export class RerenderSource implements PremasterSource {
  readonly kind = 'rerender' as const;
  private r: Renderer;
  private comp: Composition;
  constructor(comp: Composition) { this.comp = comp; this.r = new Renderer(comp); }
  read(L: Float32Array, R: Float32Array, n: number): void {
    const got = this.r.render(L, R, n);
    if (got < n) { L.fill(0, got, n); R.fill(0, got, n); }
  }
  rewind(): void { this.r = new Renderer(this.comp); }
  dispose(): void { /* nothing held */ }
}

/** A sink that discards audio (used with RerenderSource). */
export class NullSink implements PremasterSink {
  private comp: Composition;
  constructor(comp: Composition) { this.comp = comp; }
  write(): void { /* discard */ }
  finish(): PremasterSource { return new RerenderSource(this.comp); }
}
