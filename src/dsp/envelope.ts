/**
 * ADSR envelope, sample accurate.
 * Attack is a curved rise (shape: 0 = linear, 1 = exponential-like ease-out,
 * reverse = slow-blooming rise used by "Vapor"). Decay and release are
 * exponential approaches, so retriggering from any level never jumps.
 */
import { SR } from './core.ts';

export const Stage = { Idle: 0, Attack: 1, Decay: 2, Sustain: 3, Release: 4 } as const;
export type Stage = (typeof Stage)[keyof typeof Stage];

export class Adsr {
  value = 0;
  stage: Stage = Stage.Idle;
  private aInc = 0;
  private aPos = 0;
  private aStart = 0;
  private dCoef = 0;
  private rCoef = 0;
  private sustain = 1;
  private reverse = false;

  set(attack: number, decay: number, sustain: number, release: number, reverse = false): void {
    this.aInc = 1 / Math.max(1, attack * SR);
    this.dCoef = Math.exp(-1 / Math.max(1, (decay * SR) / 4.6));
    this.rCoef = Math.exp(-1 / Math.max(1, (release * SR) / 6.9));
    this.sustain = sustain;
    this.reverse = reverse;
  }
  gateOn(): void { this.stage = Stage.Attack; this.aPos = 0; this.aStart = this.value; }
  gateOff(): void { if (this.stage !== Stage.Idle) this.stage = Stage.Release; }
  /** Force a fast release (voice stealing): ~6 ms. */
  kill(): void { this.rCoef = Math.exp(-1 / (0.006 * SR / 6.9)); this.stage = Stage.Release; }
  next(): number {
    switch (this.stage) {
      case Stage.Attack: {
        this.aPos += this.aInc;
        if (this.aPos >= 1) { this.aPos = 1; this.stage = Stage.Decay; }
        const p = this.aPos;
        const shape = this.reverse ? p * p * p : p * (2 - p); // ease-out (or slow bloom)
        this.value = this.aStart + (1 - this.aStart) * shape;
        break;
      }
      case Stage.Decay:
        this.value = this.sustain + (this.value - this.sustain) * this.dCoef;
        if (Math.abs(this.value - this.sustain) < 1e-5) { this.value = this.sustain; this.stage = Stage.Sustain; }
        break;
      case Stage.Sustain: break;
      case Stage.Release:
        this.value *= this.rCoef;
        if (this.value < 1e-5) { this.value = 0; this.stage = Stage.Idle; }
        break;
      default: this.value = 0;
    }
    return this.value;
  }
  get idle(): boolean { return this.stage === Stage.Idle; }
}
