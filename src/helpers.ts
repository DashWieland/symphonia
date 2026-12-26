import type { ChordType, ArpMode, MelodyStep } from "./types";
import { SCALES, CHORD_INTERVALS } from "./types";
import { emptyMelodyStep } from "./presets";

// Convert MIDI note to frequency
export function midiToFreq(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

// Quantize a note to the current scale
export function quantizeToScale(note: number, rootNote: number, scaleIntervals: number[]): number {
  if (!scaleIntervals || scaleIntervals.length === 0) return note;
  const offset = note - rootNote;
  const octave = Math.floor(offset / 12);
  const degree = ((offset % 12) + 12) % 12;
  let closest = scaleIntervals[0]!;
  for (const interval of scaleIntervals) {
    if (Math.abs(interval - degree) < Math.abs(closest - degree)) {
      closest = interval;
    }
  }
  return rootNote + octave * 12 + closest;
}

/** Move a chord so its first note becomes `first`, keeping its shape in scale steps. */
export function transposeInScale(notes: number[], first: number, rootNote: number, scaleIntervals: number[]): number[] {
  const size = scaleIntervals.length;
  const degree = (note: number) => {
    const inScale = quantizeToScale(note, rootNote, scaleIntervals) - rootNote;
    return Math.floor(inScale / 12) * size + scaleIntervals.indexOf(((inScale % 12) + 12) % 12);
  };
  const pitch = (d: number) => rootNote + Math.floor(d / size) * 12 + scaleIntervals[((d % size) + size) % size]!;
  const shift = degree(first) - degree(notes[0] ?? first);
  return notes.map((note, i) => {
    if (i === 0) return first;
    const d = degree(note);
    return pitch(d + shift) + (note - pitch(d)); // a note between scale steps stays between them
  });
}

// Build a chord from a root note using scale-aware intervals
export function buildChord(root: number, chordType: ChordType, rootNote: number, scaleIntervals: number[]): number[] {
  const intervals = CHORD_INTERVALS[chordType];
  if (!intervals) return [root];
  return intervals.map(interval => {
    const raw = root + interval;
    // Quantize to scale for musical chord voicings
    if (chordType === "cluster") return raw; // clusters are intentionally chromatic
    return quantizeToScale(raw, rootNote, scaleIntervals);
  });
}

// Generate an arpeggio pattern across steps
export function generateArp(
  rootNote: number,
  chordType: ChordType,
  arpMode: ArpMode,
  scale: string,
  scaleRoot: number,
  stepsPerBar: number,
): MelodyStep[] {
  const scaleIntervals = SCALES[scale] ?? SCALES.chromatic!;
  const chordNotes = buildChord(rootNote, chordType, scaleRoot, scaleIntervals);

  // Build the arp sequence based on mode
  let sequence: number[] = [];
  switch (arpMode) {
    case "up":
      // Repeat chord notes ascending across 2 octaves
      for (let oct = 0; oct < 2; oct++) {
        for (const n of chordNotes) sequence.push(n + oct * 12);
      }
      break;
    case "down":
      for (let oct = 1; oct >= 0; oct--) {
        for (let i = chordNotes.length - 1; i >= 0; i--) sequence.push(chordNotes[i]! + oct * 12);
      }
      break;
    case "updown": {
      const up: number[] = [];
      for (let oct = 0; oct < 2; oct++) {
        for (const n of chordNotes) up.push(n + oct * 12);
      }
      sequence = [...up, ...up.slice(1, -1).reverse()];
      break;
    }
    case "random":
      // Random selection from chord tones across 2 octaves
      for (let i = 0; i < stepsPerBar; i++) {
        const oct = Math.floor(Math.random() * 2);
        const note = chordNotes[Math.floor(Math.random() * chordNotes.length)]!;
        sequence.push(note + oct * 12);
      }
      break;
    case "drunk":
      // Drunk walk through scale degrees starting from root
      {
        let current = rootNote;
        for (let i = 0; i < stepsPerBar; i++) {
          sequence.push(current);
          const step = Math.floor(Math.random() * 3) - 1; // -1, 0, or 1
          const currentDeg = scaleIntervals.indexOf(((current - scaleRoot) % 12 + 12) % 12);
          if (currentDeg >= 0) {
            const newDeg = Math.max(0, Math.min(scaleIntervals.length - 1, currentDeg + step));
            const octShift = Math.random() > 0.85 ? (Math.random() > 0.5 ? 12 : -12) : 0;
            current = scaleRoot + Math.floor((current - scaleRoot) / 12) * 12 + scaleIntervals[newDeg]! + octShift;
          }
        }
      }
      break;
  }

  // Map sequence to steps, cycling if needed
  const steps: MelodyStep[] = [];
  for (let i = 0; i < stepsPerBar; i++) {
    const seqNote = sequence[i % sequence.length];
    const isRest = arpMode !== "random" && arpMode !== "drunk" && Math.random() > 0.85; // occasional rests
    if (seqNote !== undefined && !isRest) {
      steps.push({
        active: true,
        notes: [seqNote],
        velocity: 0.5 + Math.random() * 0.3,
        slide: arpMode === "drunk" || (arpMode === "updown" && Math.random() > 0.7),
        tie: false,
      });
    } else {
      steps.push(emptyMelodyStep());
    }
  }
  return steps;
}

// Seeded random, so exported glitches repeat
export function seededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807 + 0) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// Pitch class to hue (12-stop color wheel)
const PITCH_HUES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
export function noteToHue(midi: number): number {
  return PITCH_HUES[midi % 12] ?? 0;
}

// Note name helpers
export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function noteName(midi: number): string {
  const name = NOTE_NAMES[midi % 12] ?? "?";
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

export function isBlackKey(midi: number): boolean {
  const n = midi % 12;
  return n === 1 || n === 3 || n === 6 || n === 8 || n === 10;
}
