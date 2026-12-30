import type { PatternState } from "./types";
import { SCALES } from "./types";

// Convert MIDI note to frequency
export function midiToFreq(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export function freqToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

/** Whether a note belongs to the pattern's key and scale. */
export function inScale(pattern: PatternState, note: number): boolean {
  const scale = SCALES[pattern.scale] ?? SCALES.chromatic!;
  return scale.includes((((note - pattern.rootNote) % 12) + 12) % 12);
}

// Seeded random, so glitches repeat
export function seededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807 + 0) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/**
 * Dice for one particular thing: the same numbers always give the same rolls, and numbers next to each other
 * give rolls that have nothing to do with each other. seededRandom alone starts almost alike from seeds that are close.
 */
export function diceFor(...numbers: number[]): () => number {
  let h = 0x9e3779b9;
  for (const n of numbers) {
    h = Math.imul(h ^ n, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return seededRandom(1 + ((h >>> 0) % 2147483646));
}

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function noteName(note: number): string {
  const midi = Math.round(note);
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
