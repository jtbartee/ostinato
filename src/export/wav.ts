/**
 * RIFF/WAVE writing and reading.
 * Master: PCM (format 1), 24-bit, little-endian, stereo.
 * Stems: IEEE float (format 3), 32-bit, with a `fact` chunk.
 * Writers are streaming: header first (sizes known in advance), then data chunks.
 */

export interface WavFormat { sampleRate: number; channels: number; bits: 16 | 24 | 32; float: boolean }

export function wavHeader(fmt: WavFormat, frames: number): Uint8Array {
  const bytesPerSample = fmt.bits / 8;
  const blockAlign = fmt.channels * bytesPerSample;
  const dataBytes = frames * blockAlign;
  const fact = fmt.float;
  const headerLen = 12 + 24 + (fact ? 12 : 0) + 8;
  const b = new ArrayBuffer(headerLen);
  const v = new DataView(b);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  let o = 0;
  str(o, 'RIFF'); v.setUint32(o + 4, headerLen - 8 + dataBytes + (dataBytes & 1), true); str(o + 8, 'WAVE'); o += 12;
  str(o, 'fmt '); v.setUint32(o + 4, 16, true);
  v.setUint16(o + 8, fmt.float ? 3 : 1, true);
  v.setUint16(o + 10, fmt.channels, true);
  v.setUint32(o + 12, fmt.sampleRate, true);
  v.setUint32(o + 16, fmt.sampleRate * blockAlign, true);
  v.setUint16(o + 20, blockAlign, true);
  v.setUint16(o + 22, fmt.bits, true);
  o += 24;
  if (fact) { str(o, 'fact'); v.setUint32(o + 4, 4, true); v.setUint32(o + 8, frames, true); o += 12; }
  str(o, 'data'); v.setUint32(o + 4, dataBytes, true);
  return new Uint8Array(b);
}

/** Encode interleaved signed 24-bit integers (already quantised) for frames [0, n). */
export function encodePcm24(qL: Int32Array, qR: Int32Array, n: number): Uint8Array {
  const out = new Uint8Array(n * 6);
  let o = 0;
  for (let i = 0; i < n; i++) {
    let x = qL[i];
    out[o++] = x & 255; out[o++] = (x >> 8) & 255; out[o++] = (x >> 16) & 255;
    x = qR[i];
    out[o++] = x & 255; out[o++] = (x >> 8) & 255; out[o++] = (x >> 16) & 255;
  }
  return out;
}

export function encodeFloat32(L: Float32Array, R: Float32Array, n: number): Uint8Array {
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { out[2 * i] = L[i]; out[2 * i + 1] = R[i]; }
  // Float32Array is little-endian on every platform the app targets (x86, ARM).
  return new Uint8Array(out.buffer);
}

export interface DecodedWav { sampleRate: number; channels: number; bits: number; float: boolean; frames: number; L: Float32Array; R: Float32Array }

/** Minimal reader for the formats written above (used by tests and verification). */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  let o = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (o + 8 <= bytes.length) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ') fmt = { format: v.getUint16(o + 8, true), channels: v.getUint16(o + 10, true), rate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
    if (id === 'data') {
      if (!fmt) throw new Error('data before fmt');
      const bps = fmt.bits / 8, frames = Math.floor(size / (bps * fmt.channels));
      const L = new Float32Array(frames), R = new Float32Array(frames);
      let p = o + 8;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < fmt.channels; c++) {
          let x: number;
          if (fmt.format === 3) x = v.getFloat32(p, true);
          else if (fmt.bits === 24) { let q = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16); if (q & 0x800000) q -= 0x1000000; x = q / 8388608; }
          else x = v.getInt16(p, true) / 32768;
          if (c === 0) L[i] = x; else if (c === 1) R[i] = x;
          p += bps;
        }
        if (fmt.channels === 1) R[i] = L[i];
      }
      return { sampleRate: fmt.rate, channels: fmt.channels, bits: fmt.bits, float: fmt.format === 3, frames, L, R };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('No data chunk');
}
