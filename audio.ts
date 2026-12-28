/** What is done to the sound before the model hears it. All of it is 16 kHz mono. */
export const RATE = 16_000;

const FRAME = RATE / 50;
/** Quieter than this all through is a muted or wrong microphone, not speech. */
const SILENCE = 0.0015;

export function loudness(pcm: Float32Array): number {
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, pcm.length));
}

/** Loudness as the ear takes it, 0 to 1, for a level bar. */
export function level(pcm: Float32Array): number {
  const decibels = 20 * Math.log10(Math.max(1e-6, loudness(pcm)));
  return Math.min(1, Math.max(0, (decibels + 60) / 40));
}

export function isSilent(pcm: Float32Array): boolean {
  for (let at = 0; at < pcm.length; at += FRAME) {
    if (loudness(pcm.subarray(at, at + FRAME)) > SILENCE) return false;
  }
  return true;
}

/** The middle of the quietest 0.3 s between `from` and `to`, where a cut splits no word. */
export function quietestPoint(pcm: Float32Array, from: number, to: number): number {
  const window = 15;
  const levels: number[] = [];
  for (let at = from; at + FRAME <= to; at += FRAME) {
    levels.push(loudness(pcm.subarray(at, at + FRAME)));
  }
  if (levels.length <= window) return Math.floor((from + to) / 2);
  let sum = levels.slice(0, window).reduce((a, b) => a + b, 0);
  let best = sum, bestAt = 0;
  for (let i = window; i < levels.length; i++) {
    sum += levels[i]! - levels[i - window]!;
    if (sum < best) [best, bestAt] = [sum, i - window + 1];
  }
  return from + Math.round((bestAt + window / 2) * FRAME);
}

/** Collects a recording and hands out pieces of it, cut at pauses, while it goes on. */
export class Recording {
  #pending = new Float32Array(0);

  /** Pieces are between `shortest` and `longest` seconds, except for the last. */
  constructor(public shortest: number, public longest: number) {}

  /** A piece that is ready to be transcribed, if there is one. */
  add(chunk: Float32Array): Float32Array<ArrayBuffer> | null {
    const joined = new Float32Array(this.#pending.length + chunk.length);
    joined.set(this.#pending);
    joined.set(chunk, this.#pending.length);
    this.#pending = joined;
    if (joined.length < this.longest * RATE) return null;
    const cut = quietestPoint(joined, this.shortest * RATE, joined.length);
    this.#pending = joined.slice(cut);
    return joined.slice(0, cut);
  }

  /** What the next piece has so far. */
  get pending(): Float32Array<ArrayBuffer> {
    return this.#pending;
  }

  /** What is left. */
  finish(): Float32Array<ArrayBuffer> {
    const rest = this.#pending.slice();
    this.#pending = new Float32Array(0);
    return rest;
  }
}

/** A 16-bit mono WAV file at 16 kHz. */
export function readWav(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  while (view.getUint32(at, false) !== 0x64617461) at += 8 + view.getUint32(at + 4, true);
  if (view.getUint32(24, true) !== RATE || view.getUint16(22, true) !== 1) {
    throw new Error("the file has to be 16 kHz mono");
  }
  const samples = new Float32Array(view.getUint32(at + 4, true) / 2);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(at + 8 + i * 2, true) / 32768;
  }
  return samples;
}
