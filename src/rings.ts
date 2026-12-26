import type { DrumStep, DrumTrack, MelodyStep, MelodyTrack, PatternState } from "./types";
import { emptyDrumStep, emptyMelodyStep } from "./presets";

// The circle. Every drum and the melody is a ring with its own number of steps. The clock never
// restarts, so rings of different lengths drift apart and come back together (see loopSteps in schedule.ts).

/** Which ring: a drum by its index, or the melody. */
export type RingId = number | "melody";
type Ring = DrumTrack | MelodyTrack;

export const MIN_RING = 2;
export const MAX_RING = 16;

export function getRing(pattern: PatternState, id: RingId): Ring {
  return id === "melody" ? pattern.melodyTrack : pattern.drumTracks[id]!;
}

/** Change one ring. Returns the same pattern if nothing changed. */
export function changeRing(pattern: PatternState, id: RingId, change: <R extends Ring>(ring: R) => R): PatternState {
  const before = getRing(pattern, id);
  const after = change(before);
  if (after === before) return pattern;
  return id === "melody"
    ? { ...pattern, melodyTrack: after as MelodyTrack }
    : { ...pattern, drumTracks: pattern.drumTracks.map((track, i) => i === id ? after as DrumTrack : track) };
}

/** Turn a ring clockwise by a number of steps. Held notes stay with the note they hold. */
export function turnRing<R extends Ring>(ring: R, by: number): R {
  const { steps } = ring;
  const shift = ((by % steps.length) + steps.length) % steps.length;
  if (shift === 0) return ring;
  return { ...ring, steps: [...steps.slice(-shift), ...steps.slice(0, -shift)] };
}

/** Give a ring a new number of steps. Steps cut off are kept aside and come back when it grows again. */
export function resizeRing<R extends Ring>(ring: R, length: number): R {
  const target = Math.max(MIN_RING, Math.min(MAX_RING, length));
  if (target === ring.steps.length) return ring;
  const all: (DrumStep | MelodyStep)[] = [...ring.steps, ...(ring.spare ?? [])];
  while (all.length < target) all.push(isMelody(ring) ? emptyMelodyStep() : emptyDrumStep());
  const spare = all.slice(target);
  return { ...ring, steps: all.slice(0, target), spare: spare.length > 0 ? spare : undefined };
}

/** Double a ring by copying it, which sounds the same until one half is changed. */
export function doubleRing<R extends Ring>(ring: R): R {
  if (ring.steps.length * 2 > MAX_RING) return ring;
  return { ...ring, steps: [...ring.steps, ...ring.steps], spare: undefined };
}

function isMelody(ring: Ring): ring is MelodyTrack {
  return "octave" in ring;
}

/** Hits or notes on a ring, each with how many steps it lasts. */
function sounds(ring: Ring): { at: number; length: number }[] {
  const { steps } = ring;
  if (!isMelody(ring)) return steps.flatMap((step, at) => step.active ? [{ at, length: 1 }] : []);
  return ring.steps.flatMap((step, at) => {
    if (!step.active || step.tie || step.notes.length === 0) return [];
    return [{ at, length: heldSteps(ring.steps, at) }];
  });
}

/** How many steps the note at `at` lasts, counting the ties after it, round the end of the ring if need be. */
export function heldSteps(steps: MelodyStep[], at: number): number {
  let length = 1;
  while (length < steps.length) {
    const next = steps[(at + length) % steps.length]!;
    if (!next.active || !next.tie) break;
    length++;
  }
  return length;
}

/** The step holding the note that a tied step continues, or null if it continues nothing. */
export function tiedTo(steps: MelodyStep[], at: number): MelodyStep | null {
  if (!steps[at]?.active || !steps[at].tie) return null;
  for (let back = 1; back < steps.length; back++) {
    const step = steps[(at - back + steps.length) % steps.length]!;
    if (!step.active) return null;
    if (!step.tie) return step;
  }
  return null;
}

export function countSounds(ring: Ring): number {
  return sounds(ring).length;
}

/** `count` places as evenly spread round a ring as they can be, the first at `from`. */
export function evenPlaces(count: number, length: number, from = 0): number[] {
  return Array.from({ length: count }, (_, i) => (from + Math.ceil((i * length) / count)) % length);
}

/**
 * Spread a ring's hits or notes evenly, keeping their order, loudness and pitch. `count` adds or
 * removes some as well. A ring that is already even stays exactly as it is.
 */
export function spreadRing<R extends Ring>(ring: R, rootNote: number, count = countSounds(ring)): R {
  const length = ring.steps.length;
  const wanted = Math.max(0, Math.min(length, count));
  const before = sounds(ring);
  const taken = new Set(before.map(s => s.at));
  // Start from a hit the ring is already even around, so adding and removing doesn't make it wander
  const isEven = (from: number) => evenPlaces(before.length, length, from).every(at => taken.has(at));
  const evenFrom = before.findIndex(s => isEven(s.at));
  if (wanted === before.length && (wanted === 0 || evenFrom >= 0)) return ring;

  const first = Math.max(0, evenFrom);
  const ordered = [...before.slice(first), ...before.slice(0, first)];
  const places = evenPlaces(wanted, length, ordered[0]?.at ?? 0);
  const gap = (i: number) => i + 1 < wanted ? Math.ceil(((i + 1) * length) / wanted) - Math.ceil((i * length) / wanted) : length - Math.ceil((i * length) / wanted);

  if (!isMelody(ring)) {
    const steps: DrumStep[] = Array.from({ length }, emptyDrumStep);
    places.forEach((at, i) => { steps[at] = ordered[i] ? (ring.steps[ordered[i].at] as DrumStep) : { active: true, velocity: 0.7, accent: false }; });
    return { ...ring, steps };
  }
  const steps: MelodyStep[] = Array.from({ length }, emptyMelodyStep);
  places.forEach((at, i) => {
    // Extra notes repeat the tune from its start
    const source = ordered[i % Math.max(1, ordered.length)];
    steps[at] = source ? ring.steps[source.at]! : { active: true, notes: [rootNote], velocity: 0.7, slide: false, tie: false };
    for (let hold = 1; hold < Math.min(source?.length ?? 1, gap(i)); hold++) {
      steps[(at + hold) % length] = { active: true, notes: [], velocity: 0.7, slide: false, tie: true };
    }
  });
  return { ...ring, steps };
}
