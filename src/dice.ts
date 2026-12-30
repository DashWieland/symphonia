import type { DrumTrack, MelodyStep, PatternState, SynthMode } from "./types";
import { clamp, inScale } from "./helpers";
import { MOOD_KEYS } from "./moods";
import { BAR } from "./presets";

// Randomizing. It throws weighted dice over patterns that tend to work, and now and then something lopsided.

/** A random number from `low` to `high`. */
export const between = (low: number, high: number) => low + Math.random() * (high - low);
const odds = (chance: number) => Math.random() < chance;
const any = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

// How likely each drum is on each step, 0 to 9: kick, snare, hat, clap, tom, rim, cymbal, perc
const GROOVE = [
  "9013204251512032", "0001900202009012", "8383838383838383", "0000600100106001",
  "0001001100121344", "1006005003005020", "5000000020000010", "0213032103130231",
];
const REST = [0, 0.08, 0.05, 0.45, 0.45, 0.45, 0.4, 0.35]; // how often each one sits a pattern out
const [HAT, CYMBAL] = [2, 6];
const [CORRUPT, TENSION] = [2, 3];

function spread(count: number, turn = 0, size = BAR): boolean[] {
  const on = Array<boolean>(size).fill(false);
  const n = Math.min(count, size);
  for (let i = 0; i < n; i++) on[(Math.floor((i * size) / n) + turn) % size] = true;
  return on;
}

/** Steps cut off a shortened ring belong to the old idea, so they don't come back with a new one. */
export function forgetSpare(ring: { spare?: ({ active: boolean } | MelodyStep)[] }) {
  ring.spare?.forEach(step => {
    step.active = false;
    if ("tie" in step) step.tie = false;
  });
}

/** What the whole kit shares, so the drums sound like one idea. */
interface Feel {
  busy: number; // 0-1
  odd: number;  // how often a drum gets an evenly spread, lopsided count instead of the usual places
}
export const newFeel = (): Feel => ({ busy: between(0.2, 1), odd: odds(0.25) ? 0.7 : 0.12 });

/** New hits for one drum. Rolled `alone`, it never comes up empty. */
export function rollDrum(track: DrumTrack, k: number, feel: Feel, alone = false) {
  const size = track.steps.length;
  const odd = odds(feel.odd);
  const rest = !alone && odds(REST[k]!);
  let on = odd
    ? spread(any(k === HAT ? [7, 9, 11, 13] : k === CYMBAL ? [1, 2, 3] : [3, 5, 6, 7]), Math.floor(between(0, size)), size)
    : [...GROOVE[k]!].slice(0, size).map(w => w === "9" || odds((+w / 9) * (0.45 + feel.busy * 0.8)));
  if (!on.some(Boolean)) on = spread(1, any([0, 4, 6, 10, 14]), size);
  if (rest) on = on.map(() => false);
  forgetSpare(track);
  track.steps.forEach((step, i) => {
    step.active = on[i]!;
    step.accent = false;
    step.velocity = i % 4 === 0 ? between(0.75, 1) : i % 2 === 0 ? between(0.55, 0.9) : between(0.3, 0.7);
  });
}

/** A new melody in the same key: a short idea that wanders by steps, comes round again, and changes a little when it does. */
export function rollMelody(p: PatternState, low: number) {
  const pool: number[] = [];
  for (let m = low; m <= low + 19; m++) if (inScale(p, m)) pool.push(m);
  const inPool = (i: number) => clamp(i, 0, pool.length - 1);

  const chords = odds(0.25);
  const size = chords ? any([4, 8]) : any([4, 8, 8, 16]);
  const busy = chords ? 0.3 : between(0.35, 0.8);
  const idea: (number | "hold" | null)[] = [];
  let at = any([0, 2, 4]);
  for (let i = 0; i < size; i++) {
    if (i && !odds(busy)) {
      idea.push(idea[i - 1] && odds(chords ? 0.75 : 0.35) ? "hold" : null);
      continue;
    }
    idea.push(at);
    at = inPool(at + any([-1, 1, -1, 1, 2, -2, 0, odds(0.3) ? 4 : -3]));
  }

  const { steps } = p.melodyTrack;
  let now: MelodyStep | null = null;
  forgetSpare(p.melodyTrack);
  for (let i = 0; i < steps.length; i++) {
    let q = idea[i % size]!;
    if (i >= size && odds(0.2)) q = typeof q === "number" ? inPool(q + any([-2, -1, 1, 2])) : q === null && odds(0.3) ? 0 : q;
    if (q === "hold" && now && i % size) {
      steps[i] = { ...structuredClone(now), tie: true, slide: false };
      continue;
    }
    if (typeof q !== "number") {
      steps[i] = { ...steps[i]!, active: false, tie: false, slide: false };
      now = null;
      continue;
    }
    const notes = (chords ? [q, q + 2, q + 4] : [q]).filter(n => n < pool.length).map(n => pool[n]!);
    now = steps[i] = { active: true, notes, velocity: i % 4 ? between(0.55, 0.85) : between(0.75, 0.95), tie: false, slide: odds(0.12) };
  }
}

/** Which glitch suits a step. */
type PickGlitch = (step: number) => number;

/** Where a mood acts: everywhere, or on a few steps that lean towards the end of the bar. */
export function rollPlaces(p: PatternState, mood: number, glitch: PickGlitch) {
  const ring = p.moodRings[mood]!;
  const size = ring.steps.length;
  forgetSpare(ring);
  ring.placed = odds(mood === CORRUPT ? 0.8 : 0.55);
  ring.steps.forEach(step => { step.active = false; });
  if (!ring.placed) return;
  const count = Math.min(any([2, 3, 4, 6]), size);
  const from = Math.max(0, Math.round(any([1, 1, 0.5, 0.75]) * size) - count);
  const run = mood === TENSION || odds(0.4);
  const loose = spread(any([1, 2, 3, 5]), Math.floor(between(0, size)), size);
  ring.steps.forEach((step, i) => {
    if (run ? i >= from && i < from + count : loose[i]) Object.assign(step, { active: true, velocity: between(0.6, 1), glitch: glitch(i) });
  });
}

/** The moods, where they act, and the melody's voice. Between one and three moods lead and the rest stay out of the way. */
export function rollEffects(p: PatternState, glitch: PickGlitch) {
  const lead = [0, 1, 2, 3, 4].sort(() => Math.random() - 0.5).slice(0, any([1, 2, 2, 3]));
  p.surreal = { ...p.surreal };
  MOOD_KEYS.forEach((key, q) => {
    p.surreal[key] = lead.includes(q) ? between(0.25, 0.85) : odds(0.3) ? between(0, 0.15) : 0;
    if (lead.includes(q)) rollPlaces(p, q, glitch);
    else p.moodRings[q]!.placed = false;
  });
  p.own = p.own.map(() => null);
  if (odds(0.6)) {
    for (const k of [any([0, 1, 2, 3]), any([4, 5, 6, 7, 8])].slice(0, any([1, 2]))) {
      const mood = any(lead);
      p.own[k] = MOOD_KEYS.map((key, q) => (q === mood ? { v: odds(0.5) ? 0 : between(0.4, 1), a: p.surreal[key] } : null));
    }
  }
  p.synthMode = any<SynthMode>(["subtractive", "fm", "pluck"]);
  p.voice = [between(0.2, 0.9), Math.random() ** 2 * 0.8, between(0.2, 0.8), odds(0.3) ? between(0, 0.6) : 0, odds(0.4) ? between(0, 0.8) : 0];
}
