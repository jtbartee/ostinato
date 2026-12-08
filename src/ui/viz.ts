/**
 * Arrangement / loudness / waveform display. Every mark is real data:
 * - section blocks from the arrangement (label, kind),
 * - one lane per instrument showing when it is active,
 * - the mastered waveform's 100 ms peak envelope (streamed while mastering),
 * - the measured short-term loudness (EBU, 3 s) of the master.
 * Static layers are cached; only the playhead is redrawn while playing.
 */
import { LEAD_IN_SEC } from '../engine/compose.ts';

export interface VizData {
  duration: number;
  barSec: number;
  sections: { label: string; kind: string; startBar: number; bars: number; material: string; instruments: { inst: number; enterBar: number; exitBar: number }[] }[];
  instruments: { label: string; role: string }[];
  shortTerm: number[];
  peaks: number[];
}

const C = {
  bg: '#181b19', grid: '#262b27', text: '#bdb7a8', dim: '#75836f', sage: '#9fae98', amber: '#d9a35b', moss: '#4f6f66', ivory: '#ece6d6',
};
const MATERIAL = ['#4f6f66', '#6d7b5a', '#7a6a4f', '#5a6878', '#6b5a6e'];

export class Viz {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private layer: HTMLCanvasElement | null = null;
  private data: VizData | null = null;
  private dpr = 1;
  private w = 0; private h = 0;
  private playhead = -1;
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas);
  }
  private resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(10, Math.round(r.width));
    this.h = Math.max(10, Math.round(r.height));
    this.canvas.width = this.w * this.dpr;
    this.canvas.height = this.h * this.dpr;
    this.layer = null;
    this.draw();
  }
  set(data: VizData | null): void { this.data = data; this.layer = null; this.draw(); }
  /** Append mastered peaks as they stream in (100 ms resolution). */
  addPeaks(peaks: Float32Array, fromSec: number): void {
    if (!this.data) return;
    const i0 = Math.round(fromSec * 10);
    for (let i = 0; i < peaks.length; i++) this.data.peaks[i0 + i] = peaks[i];
    this.layer = null;
    this.draw();
  }
  setPlayhead(sec: number): void { this.playhead = sec; this.draw(); }
  /** Seconds at a client x coordinate. */
  timeAt(clientX: number): number {
    const r = this.canvas.getBoundingClientRect();
    return this.data ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * this.data.duration : 0;
  }
  private buildLayer(): HTMLCanvasElement {
    const cv = document.createElement('canvas');
    cv.width = this.w * this.dpr; cv.height = this.h * this.dpr;
    const g = cv.getContext('2d')!;
    g.scale(this.dpr, this.dpr);
    const W = this.w, H = this.h, d = this.data!;
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
    const x = (sec: number) => (sec / d.duration) * W;
    const barX = (bar: number) => x(LEAD_IN_SEC + bar * d.barSec);
    const top = 22, waveH = Math.round(H * 0.3), lanesTop = top + 4, lanesBottom = H - waveH - 6;
    const nI = Math.max(1, d.instruments.length);
    const laneH = Math.max(3, (lanesBottom - lanesTop) / nI);
    const mats = Array.from(new Set(d.sections.map((s) => s.material)));
    g.font = '11px ui-sans-serif, -apple-system, sans-serif';
    g.textBaseline = 'middle';
    // sections
    for (const s of d.sections) {
      const x0 = barX(s.startBar), x1 = barX(s.startBar + s.bars);
      g.fillStyle = MATERIAL[mats.indexOf(s.material) % MATERIAL.length];
      g.globalAlpha = 0.85;
      g.fillRect(x0 + 0.5, 3, Math.max(1, x1 - x0 - 1), top - 6);
      g.globalAlpha = 1;
      if (x1 - x0 > 18) { g.fillStyle = C.ivory; g.fillText(s.label, x0 + 5, top / 2); }
      g.fillStyle = C.grid; g.fillRect(Math.round(x0), top, 1, H - top);
      // instrument activity
      for (const si of s.instruments) {
        const y = lanesTop + si.inst * laneH;
        const role = d.instruments[si.inst]?.role ?? '';
        g.fillStyle = role === 'motif' || si.inst === 0 ? C.amber : role === 'bass' ? '#8a9a7f' : role.startsWith('rhythm') || role === 'accent' ? '#a8a08a' : role === 'texture' || role === 'atmosphere' ? C.moss : C.sage;
        g.globalAlpha = 0.75;
        g.fillRect(barX(s.startBar + si.enterBar), y + laneH * 0.2, Math.max(1, barX(s.startBar + si.exitBar) - barX(s.startBar + si.enterBar)), Math.max(2, laneH * 0.6));
        g.globalAlpha = 1;
      }
    }
    // lane labels (left, on a dark plate so they stay legible over activity bars)
    g.font = '10px ui-sans-serif, -apple-system, sans-serif';
    if (laneH >= 9) d.instruments.forEach((ins, k) => {
      const y = lanesTop + k * laneH + laneH / 2;
      const tw = g.measureText(ins.label).width;
      g.fillStyle = 'rgba(24,27,25,0.82)'; g.fillRect(2, y - 6, tw + 6, 12);
      g.fillStyle = C.text; g.fillText(ins.label, 5, y);
    });
    // waveform peak envelope (mirrored)
    const mid = H - waveH / 2 - 2;
    g.fillStyle = C.sage;
    g.globalAlpha = 0.55;
    const n = d.peaks.length;
    for (let px = 0; px < W; px++) {
      const a = Math.floor((px / W) * d.duration * 10), b = Math.max(a + 1, Math.floor(((px + 1) / W) * d.duration * 10));
      let m = 0;
      for (let i = a; i < b && i < n; i++) m = Math.max(m, d.peaks[i] || 0);
      const hh = m * (waveH / 2 - 2);
      if (hh > 0.3) g.fillRect(px, mid - hh, 1, hh * 2);
    }
    g.globalAlpha = 1;
    // short-term loudness (−40…0 LUFS across the waveform band)
    if (d.shortTerm.length) {
      g.strokeStyle = C.amber; g.lineWidth = 1.2; g.beginPath();
      let started = false;
      d.shortTerm.forEach((v, i) => {
        if (!Number.isFinite(v) || v < -60) { started = false; return; }
        const px = x(i + 3), py = H - 4 - ((Math.max(-40, Math.min(0, v)) + 40) / 40) * (waveH - 6);
        if (!started) { g.moveTo(px, py); started = true; } else g.lineTo(px, py);
      });
      g.stroke();
      g.fillStyle = C.dim; g.fillText('short-term LUFS', W - 92, H - waveH + 6);
    }
    return cv;
  }
  private draw(): void {
    const g = this.ctx;
    if (!this.w) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (!this.data) { g.fillStyle = C.bg; g.fillRect(0, 0, this.canvas.width, this.canvas.height); return; }
    if (!this.layer) this.layer = this.buildLayer();
    g.drawImage(this.layer, 0, 0);
    if (this.playhead >= 0) {
      const px = (this.playhead / this.data.duration) * this.w * this.dpr;
      g.fillStyle = C.ivory;
      g.fillRect(Math.round(px), 0, Math.max(1, this.dpr), this.canvas.height);
    }
  }
}
