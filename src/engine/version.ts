/**
 * Engine versioning.
 *
 * ENGINE_VERSION identifies the generation algorithm. A seed + settings pair
 * reproduces the same composition only within the same ENGINE_VERSION. Any
 * change that alters composition decisions or synthesis must bump it.
 */
export const ENGINE_VERSION = '1.0.0';

/** Internal & export sample rate (Hz). */
export const SAMPLE_RATE = 48000;

/** Ticks per quarter note for the canonical musical timeline. Divisible by 3 and 16. */
export const PPQ = 960;

/** One sixteenth-note grid step, in ticks. */
export const STEP_TICKS = PPQ / 4;

/** Tuning reference. */
export const A4_HZ = 440;

export const MIN_DURATION_SEC = 60;
export const MAX_DURATION_SEC = 30 * 60;
