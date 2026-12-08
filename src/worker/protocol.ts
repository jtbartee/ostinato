import type { Settings } from '../engine/types.ts';
import type { Stage } from '../pipeline/pipeline.ts';
import type { StemName } from '../render/renderer.ts';

export type ToWorker =
  | { type: 'generate'; id: number; settings: Settings }
  | { type: 'stems'; id: number }
  | { type: 'cancel'; id: number };

export interface Summary {
  title: string;
  filename: string;
  json: unknown;
}

export type FromWorker =
  | { type: 'progress'; id: number; stage: Stage | 'stems'; fraction: number; detail?: string; overall: number }
  | { type: 'peaks'; id: number; peaks: Float32Array; fromSec: number }
  | { type: 'done'; id: number; wav: Blob; midi: Blob; jsonText: string; summary: Summary; spool: string }
  | { type: 'stemsDone'; id: number; stems: { name: StemName; label: string; file: Blob; bytes: number }[]; storage: string }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number; message: string };
