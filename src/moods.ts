import type { MoodRing, MoodStep, Own, PatternState, SurrealParams } from "./types";

// Where in the loop each mood acts, and how much of it each ring gets. A mood that hasn't been placed acts
// everywhere, exactly as its slider says. A placed one acts only on its filled steps, each as strongly as it's filled.

export const MOOD_KEYS = ["grotesqueness", "institutionalDecay", "digitalCorruption", "visceralTension", "cosmicDread"] as const;
const [GROTESQUE, , CORRUPT, TENSION] = [0, 1, 2, 3];
/** What Corrupt can do to a step it has been placed on. The first three repeat it. */
export const GLITCHES = ["×2", "×3", "×4", "again", "swap", "octave"] as const;
/** Passed as a ring's number to mean every ring that has no moods of its own. */
export const SHARED = -1;

/** The moods on one step, and what has to happen there because somebody put it there. */
export interface Placed {
  surreal: SurrealParams;
  wind: number; // how wound up Tension is, 0 to 1
  glitch?: { kind: number; amount: number };
  limb?: number;
}

const wrap = (i: number, n: number) => ((i % n) + n) % n;
const eachMood = (value: (key: keyof SurrealParams, i: number) => number) =>
  Object.fromEntries(MOOD_KEYS.map((key, i) => [key, value(key, i)])) as unknown as SurrealParams;

/** How wound up a bar is, 0 to 1, at `through` (also 0 to 1). More tension starts it earlier. */
export function windAt(through: number, tension: number): number {
  if (tension <= 0) return 0;
  const length = 0.25 + 0.75 * tension;
  return Math.max(0, (through - (1 - length)) / length);
}

/** Tension winds up through each filled stretch and lets go where the stretch ends. */
function through(steps: MoodStep[], i: number): number {
  const n = steps.length;
  const on = (q: number) => steps[wrap(q, n)]!.active;
  if (steps.every(s => s.active)) return i / (n - 1);
  let before = 0, after = 0;
  while (on(i - before - 1)) before++;
  while (on(i + after + 1)) after++;
  return before + after ? before / (before + after) : 1;
}

/** These amounts of the moods, as they stand on step `count`. */
export function moodsAt(surreal: SurrealParams, rings: MoodRing[], count: number, stepsPerBar = 16): Placed {
  const now = { ...surreal };
  // Visceral Tension: every bar winds up and lets go on beat one, with no dice involved.
  // The slider sets how early it starts, from the last beat to the whole bar, and how far it goes
  const out: Placed = { surreal: now, wind: windAt(wrap(count, stepsPerBar) / Math.max(1, stepsPerBar - 1), surreal.visceralTension) };
  rings.forEach((ring, m) => {
    if (!ring.placed) return;
    const i = wrap(count, ring.steps.length);
    const step = ring.steps[i]!;
    const key = MOOD_KEYS[m]!;
    const amount = step.active ? surreal[key] * step.velocity : 0;
    now[key] = amount;
    if (m === TENSION) out.wind = windAt(through(ring.steps, i), amount);
    if (m === CORRUPT && amount) out.glitch = { kind: step.glitch, amount: step.velocity };
    if (m === GROTESQUE) out.limb = amount;
  });
  return out;
}

/** A ring's own amount after the slider for all has moved. It goes along in proportion: all the way down
 *  takes it to nothing, all the way up takes it to full, and coming back brings it back to where it was.
 *  A ring turned to nothing on purpose stays there. */
export function follow(own: Own | null | undefined, all: number): number {
  if (!own) return all;
  const { v, a } = own;
  if (v <= 0 || all === a) return v;
  return all < a ? (v * all) / a : v ** ((1 - all) / (1 - a));
}

/** Whether a ring has moods of its own. */
export const isOwn = (pattern: PatternState, ring: number) => !!pattern.own[ring]?.some(Boolean);
export const ownRings = (pattern: PatternState) => pattern.own.flatMap((_, ring) => (isOwn(pattern, ring) ? [ring] : []));

/** How much of each mood one ring has: what the sliders for all say, unless the ring has its own. */
export function amounts(pattern: PatternState, ring: number): SurrealParams {
  const own = pattern.own[ring];
  return own ? eachMood((key, i) => follow(own[i], pattern.surreal[key])) : pattern.surreal;
}

/** The moods as they stand on one step, for one ring or for all that share them. */
export function moodsOn(pattern: PatternState, count: number, ring = SHARED): Placed {
  return moodsAt(amounts(pattern, ring), pattern.moodRings, count, pattern.stepsPerBar);
}

/** The moods for a sound that belongs to no step: only those that act everywhere. */
export function moodsAnywhere(pattern: PatternState, ring = SHARED): Placed {
  const all = amounts(pattern, ring);
  return { surreal: eachMood((key, i) => (pattern.moodRings[i]!.placed ? 0 : all[key])), wind: 0 };
}
