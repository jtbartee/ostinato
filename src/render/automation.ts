/** Breakpoint automation evaluated in samples (linear interpolation, held at the ends). */
export class Lane {
  private t: Float64Array;
  private v: Float64Array;
  private i = 0;
  constructor(points: [number, number][], toSample: (tick: number) => number) {
    const pts = points.slice().sort((a, b) => a[0] - b[0]);
    this.t = Float64Array.from(pts.map((p) => toSample(p[0])));
    this.v = Float64Array.from(pts.map((p) => p[1]));
  }
  /** Value at sample s. Calls must be (mostly) monotonic for O(1) amortised cost. */
  at(s: number): number {
    const t = this.t, v = this.v, n = t.length;
    if (n === 0) return 0;
    if (s <= t[0]) { this.i = 0; return v[0]; }
    if (s >= t[n - 1]) { this.i = n - 1; return v[n - 1]; }
    if (this.i >= n - 1 || t[this.i] > s) this.i = 0;
    while (this.i < n - 2 && t[this.i + 1] <= s) this.i++;
    const t0 = t[this.i], t1 = t[this.i + 1];
    return t1 > t0 ? v[this.i] + ((v[this.i + 1] - v[this.i]) * (s - t0)) / (t1 - t0) : v[this.i + 1];
  }
  get empty(): boolean { return this.t.length === 0; }
}

export const dbToLin = (db: number) => (db <= -120 ? 0 : Math.pow(10, db / 20));
