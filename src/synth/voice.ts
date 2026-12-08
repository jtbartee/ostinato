/**
 * Voice base class. A voice renders mono audio into a scratch buffer; the owning
 * instrument applies per-voice panning and mixes. Gate timing is sample-accurate:
 * the voice counts down its gate length and enters release by itself.
 */
import type { Rng } from '../engine/rng.ts';

export interface NoteOn {
  freq: number;
  /** 0..1 */
  vel: number;
  gateSamples: number;
  /** Glide time in seconds from the previous pitch (mono legato), 0 = none. */
  glideSec: number;
  /** Retrigger on a voice that is still sounding (mono legato). */
  legato: boolean;
  /** MIDI pitch or drum piece index. */
  key: number;
}

export abstract class Voice {
  /** Producing sound (or about to). */
  sounding = false;
  gated = false;
  gateLeft = 0;
  order = 0;
  key = -1;
  panL = Math.SQRT1_2;
  panR = Math.SQRT1_2;
  protected rng: Rng;
  constructor(rng: Rng) { this.rng = rng; }

  /** Whether the voice was still sounding when this trigger arrived. */
  protected wasSounding = false;

  trigger(n: NoteOn): void {
    this.wasSounding = this.sounding;
    this.key = n.key;
    this.gated = true;
    this.gateLeft = Math.max(1, n.gateSamples);
    this.sounding = true;
    this.begin(n);
  }

  /** Render samples [from, to) into out (overwriting). */
  render(out: Float32Array, from: number, to: number): void {
    let i = from;
    while (i < to) {
      let end = to;
      if (this.gated && this.gateLeft < end - i) end = i + this.gateLeft;
      if (end > i) {
        if (this.sounding) this.process(out, i, end);
        else out.fill(0, i, end);
      }
      if (this.gated) {
        this.gateLeft -= end - i;
        if (this.gateLeft <= 0) { this.gated = false; this.noteOff(); }
      }
      i = end;
    }
  }

  protected abstract begin(n: NoteOn): void;
  protected abstract noteOff(): void;
  /** Fast (~6 ms) fade for voice stealing. */
  abstract kill(): void;
  protected abstract process(out: Float32Array, from: number, to: number): void;
  /** Current amplitude level estimate (for steal choice). */
  abstract get level(): number;
}
