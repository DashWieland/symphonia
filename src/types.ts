// ---- Surreal parameter mapping ----
// These "emotional" parameters map to real synth parameters underneath
export interface SurrealParams {
  grotesqueness: number;     // 0-1: distortion + detuning + harmonic complexity
  institutionalDecay: number; // 0-1: lo-fi degradation, filter sweep, bit crush
  digitalCorruption: number;  // 0-1: glitch probability, stutter, pitch randomization
  visceralTension: number;    // 0-1: envelope sharpness, resonance, compression
  cosmicDread: number;        // 0-1: reverb size, delay feedback, pitch shift down
}

export interface DrumStep {
  active: boolean;
  velocity: number; // 0-1
  accent: boolean;
}

export interface MelodyStep {
  active: boolean;
  notes: number[];    // MIDI note numbers (polyphony — multiple notes per step)
  velocity: number;   // 0-1
  slide: boolean;     // glide to next note
  tie: boolean;       // sustain from previous step (don't retrigger)
}

export interface DrumTrack {
  name: string;
  steps: DrumStep[]; // the ring: its length is how many steps there are, whatever the other tracks have
  spare?: DrumStep[]; // steps cut off by shortening the ring, put back when it grows
  muted: boolean;
  volume: number; // 0-1
}

export interface MelodyTrack {
  steps: MelodyStep[];
  spare?: MelodyStep[];
  muted: boolean;
  volume: number; // 0-1
}

// Melody synthesis models
export type SynthMode = "subtractive" | "fm" | "pluck";

/** One step of a mood that has been placed. `velocity` is how strong it is there. */
export interface MoodStep {
  active: boolean;
  velocity: number; // 0-1
  glitch: number;   // which glitch Corrupt plays here: see GLITCHES in moods.ts
}

/** Where in the loop a mood acts. Until it's placed it acts everywhere, exactly as its slider says. */
export interface MoodRing {
  placed: boolean;
  steps: MoodStep[];
  spare?: MoodStep[];
}

/** An amount one ring has to itself, though there's a slider for all of them:
 *  what it was set to, and where the slider for all stood at the time. See `follow` in moods.ts. */
export interface Own {
  v: number;
  a: number;
}

export interface PatternState {
  tempo: number; // BPM
  swing: number; // 0-1
  stepsPerBar: number; // 16. Rings may be shorter: see rings.ts
  drumTracks: DrumTrack[];
  melodyTrack: MelodyTrack;
  surreal: SurrealParams;
  moodRings: MoodRing[];             // where each mood acts, in the order of MOOD_KEYS
  own: ((Own | null)[] | null)[];    // each ring's own moods, for the rings that have them. The melody is last
  mix: number;                       // the loudness slider for every ring
  levels: Own[];                     // each ring's own loudness against it
  voice: number[];                   // the melody's voice, 0-1 each: see VOICE in voice.ts
  masterVolume: number;
  scale: string;   // e.g. "phrygian", "chromatic"
  rootNote: number; // MIDI note for root
  synthMode: SynthMode; // melody synthesis model
  print: number;   // which dots the picture is printed in (PRINTS in print.ts), or -1 for the preset's own
}

export interface PresetDefinition {
  name: string;
  defaultState: Partial<PatternState>;
}

// Drum voice types for synthesis
export type DrumVoice = "kick" | "snare" | "hihat" | "clap" | "tom" | "rim" | "cymbal" | "perc";

export const DRUM_VOICES: { name: string; voice: DrumVoice }[] = [
  { name: "KICK", voice: "kick" },
  { name: "SNARE", voice: "snare" },
  { name: "HAT", voice: "hihat" },
  { name: "CLAP", voice: "clap" },
  { name: "TOM", voice: "tom" },
  { name: "RIM", voice: "rim" },
  { name: "CYM", voice: "cymbal" },
  { name: "PERC", voice: "perc" },
];

export const SCALES: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  pentatonic_minor: [0, 3, 5, 7, 10],
  whole_tone: [0, 2, 4, 6, 8, 10],
  hungarian_minor: [0, 2, 3, 6, 7, 8, 11],
};

export const SCALE_NAMES: Record<string, string> = {
  chromatic: "Chromatic",
  phrygian: "Phrygian",
  minor: "Natural Minor",
  major: "Major",
  dorian: "Dorian",
  locrian: "Locrian",
  pentatonic_minor: "Pentatonic Minor",
  whole_tone: "Whole Tone",
  hungarian_minor: "Hungarian Minor",
};
