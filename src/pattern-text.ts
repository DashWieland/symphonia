import type { DrumStep, MelodyStep, MoodStep, Own, PatternState, SynthMode } from "./types";
import { SCALES } from "./types";
import { clamp } from "./helpers";
import { MOOD_KEYS } from "./moods";
import { BAR, PRESETS, applyPreset } from "./presets";
import { MIN_RING, resizeRing } from "./rings";

// Loops written small, for saving and for links. The short names keep links short; changing what one means
// breaks everybody's saved work, so only ever add to them.

/** One of the four versions of a loop, and the preset it started from. */
export interface Scene {
  pattern: PatternState;
  preset: string;
}
/** Everything open at once. */
export interface LoopSet {
  scenes: (Scene | null)[];
  cur: number; // which scene is open
  name: string;
}

export const SCENES = 4;
const NO_PRESET = "Blank Canvas";
export const knownPreset = (name: unknown) => PRESETS.find(p => p.name === name)?.name ?? NO_PRESET;

type SmallRing<S> = [size: number, muted: number, volume: number, steps: (S | 0)[]];
type SmallOwn = [value: number, all: number];
export interface SmallPattern {
  d: SmallRing<number>[];                                     // drums: loudness, with a minus sign for an accent
  m: SmallRing<number[]>;                                     // melody: loudness, tie, slide, then notes
  q: [size: number, placed: number, steps: (number[] | 0)[]][]; // moods: strength, glitch
  s: number[];                                                // the mood sliders
  o: (((SmallOwn | null)[]) | null)[];                        // each ring's own moods
  l: SmallOwn[];                                              // each ring's own loudness
  x: number;                                                  // the loudness slider
  c: number[];                                                // the melody's voice
  y: string;
  k: [root: number, scale: string];
  b: [tempo: number, swing: number];
  g: number;                                                  // master volume
  t: number;                                                  // the picture's dots, -1 for the preset's own. Missing from anything saved before 27 December 2026
}

const round = (v: number) => Math.round(v * 100) / 100;
/** A number read from outside: kept in range, or `or` if it isn't one. */
const num = (v: unknown, or: number, low = 0, high = 1) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, low, high) : or);

/** Steps cut off a shortened ring go along, so they can still come back. */
const allSteps = <S>(ring: { steps: S[]; spare?: S[] }): S[] => [...ring.steps, ...(ring.spare ?? [])];

export function shrink(p: PatternState): SmallPattern {
  const own = ({ v, a }: Own): SmallOwn => [round(v), round(a)];
  return {
    d: p.drumTracks.map(t => [t.steps.length, +t.muted, round(t.volume), allSteps(t).map(s => (s.active ? round(s.velocity) * (s.accent ? -1 : 1) : 0))]),
    m: [p.melodyTrack.steps.length, +p.melodyTrack.muted, round(p.melodyTrack.volume), allSteps(p.melodyTrack).map(s => (s.active ? [round(s.velocity), +s.tie, +s.slide, ...s.notes] : 0))],
    q: p.moodRings.map(r => [r.steps.length, +r.placed, allSteps(r).map(s => (s.active ? [round(s.velocity), s.glitch] : 0))]),
    s: MOOD_KEYS.map(key => round(p.surreal[key])),
    o: p.own.map(ring => ring && ring.map(x => x && own(x))),
    l: p.levels.map(own),
    x: round(p.mix),
    c: p.voice.map(round),
    y: p.synthMode,
    k: [p.rootNote, p.scale],
    b: [p.tempo, round(p.swing)],
    g: round(p.masterVolume),
    t: p.print,
  };
}

const VOICES: SynthMode[] = ["subtractive", "fm", "pluck"];
const setTempo = (v: unknown, or: number) => Math.round(num(v, or, 30, 300));
const isNote = (m: unknown): m is number => Number.isInteger(m) && (m as number) > 11 && (m as number) < 116;

/** Anything missing or odd falls back to an empty pattern, and a wreck throws. */
export function grow(o: SmallPattern): PatternState {
  const p = applyPreset(NO_PRESET);
  /** Fill a 16-step ring, then cut it to its size. */
  const fill = <S extends { active: boolean }>(steps: S[], list: unknown[], make: (small: never) => Partial<S>): S[] =>
    steps.map((step, i) => (list[i] ? { ...step, ...make(list[i] as never) } : { ...step, active: false }));
  const size = (n: unknown) => Math.round(num(n, BAR, MIN_RING, BAR));

  p.drumTracks = p.drumTracks.map((track, k) => {
    const [n, muted, volume, list] = o.d[k]!;
    const steps = fill<DrumStep>(track.steps, list, (s: number) => ({ active: true, velocity: num(Math.abs(s), 0.8, 0.05), accent: s < 0 }));
    return resizeRing({ ...track, steps, muted: !!muted, volume: num(volume, 0.8) }, size(n));
  });
  {
    const [n, muted, volume, list] = o.m;
    const steps = fill<MelodyStep>(p.melodyTrack.steps, list, (s: number[]) => {
      const notes = s.slice(3).filter(isNote);
      return { active: notes.length > 0 || !!s[1], velocity: num(s[0], 0.8, 0.05), tie: !!s[1], slide: !!s[2], notes };
    });
    p.melodyTrack = resizeRing({ ...p.melodyTrack, steps, muted: !!muted, volume: num(volume, 0.7) }, size(n));
  }
  p.moodRings = p.moodRings.map((ring, k) => {
    const [n, placed, list] = o.q[k]!;
    const steps = fill<MoodStep>(ring.steps, list, (s: number[]) => ({ active: true, velocity: num(s[0], 1, 0.05), glitch: Math.round(num(s[1], 1, 0, 5)) }));
    return resizeRing({ ...ring, steps, placed: !!placed }, size(n));
  });

  const own = (x: unknown): Own | null => (Array.isArray(x) ? { v: num(x[0], 0), a: num(x[1], 0) } : null);
  MOOD_KEYS.forEach((key, i) => { p.surreal[key] = num(o.s?.[i], 0); });
  p.own = p.own.map((_, k) => {
    const ring = o.o?.[k];
    return Array.isArray(ring) ? MOOD_KEYS.map((_, i) => own(ring[i])) : null;
  });
  p.levels = p.levels.map((level, k) => own(o.l?.[k]) ?? level);
  p.mix = num(o.x, 0.8);
  p.voice = p.voice.map((v, i) => num(o.c?.[i], v));
  p.synthMode = VOICES.find(v => v === o.y) ?? p.synthMode;
  p.rootNote = Math.round(num(o.k?.[0], p.rootNote, 12, 96));
  if (SCALES[o.k?.[1]]) p.scale = o.k[1];
  p.tempo = setTempo(o.b?.[0], p.tempo);
  p.swing = num(o.b?.[1], p.swing);
  p.masterVolume = num(o.g, p.masterVolume, 0.1);
  p.print = Math.round(num(o.t, -1, -1, 5));
  return p;
}

export function packSet({ scenes, cur, name }: LoopSet): string {
  return JSON.stringify({ v: 1, cur, name, scenes: scenes.map(s => s && { ...shrink(s.pattern), preset: s.preset }) });
}

/** Read a set back. Throws if there is nothing usable in it. */
export function unpackSet(text: string): LoopSet {
  const o = JSON.parse(text) as { cur?: number; name?: unknown; scenes: ((SmallPattern & { preset?: string }) | null)[] };
  const scenes = Array.from({ length: SCENES }, (_, i) => {
    const small = o.scenes[i];
    return small ? { pattern: grow(small), preset: knownPreset(small.preset) } : null;
  });
  const cur = scenes[o.cur ?? 0] ? o.cur ?? 0 : scenes.findIndex(Boolean);
  if (cur < 0) throw new Error("There is no scene in this loop");
  return { scenes, cur, name: typeof o.name === "string" ? o.name.slice(0, 40) : "" };
}

/** What a pattern looked like before loops had scenes, placed moods or a voice. */
interface OldRing<S> { steps: S[]; spare?: S[]; muted?: boolean; volume?: number }
export interface OldPattern {
  tempo: number;
  swing?: number;
  scale?: string;
  rootNote?: number;
  synthMode?: string;
  masterVolume?: number;
  surreal?: Partial<PatternState["surreal"]>;
  drumTracks: OldRing<DrumStep>[];
  melodyTrack: OldRing<MelodyStep>;
}

export function isOldPattern(o: unknown): o is OldPattern {
  const p = o as OldPattern | null;
  const ring = (r: OldRing<unknown> | undefined) => Array.isArray(r?.steps) && r.steps.length > 0 && r.steps.every(s => typeof s === "object" && s !== null);
  return typeof p?.tempo === "number" && Array.isArray(p.drumTracks) && p.drumTracks.every(ring) && ring(p.melodyTrack);
}

/** Bring a pattern from the old Symphonia over. Rings keep the lengths they had. */
export function fromOldPattern(old: OldPattern): PatternState {
  const p = applyPreset(NO_PRESET);
  /** Make a ring whole again, so there's something to grow back into, then cut it to the length it had. */
  const cut = <R extends PatternState["melodyTrack"] | PatternState["drumTracks"][number]>(ring: R) => resizeRing(resizeRing(ring, BAR), ring.steps.length);
  p.drumTracks = p.drumTracks.map((track, k) => {
    const from = old.drumTracks[k];
    if (!from) return track;
    const step = (s: DrumStep): DrumStep => ({ active: !!s.active, velocity: num(s.velocity, 0.7, 0.05), accent: !!s.accent });
    return cut({ ...track, muted: !!from.muted, volume: num(from.volume, 0.8), steps: from.steps.slice(0, BAR).map(step), spare: from.spare?.map(step) });
  });
  const step = (s: MelodyStep): MelodyStep => {
    const notes = (s.notes ?? []).filter(isNote);
    return { active: !!s.active && (notes.length > 0 || !!s.tie), notes, velocity: num(s.velocity, 0.7, 0.05), slide: !!s.slide, tie: !!s.active && !!s.tie };
  };
  const { melodyTrack: tune } = old;
  p.melodyTrack = cut({ muted: !!tune.muted, volume: num(tune.volume, 0.7), steps: tune.steps.slice(0, BAR).map(step), spare: tune.spare?.map(step) });
  p.levels = [...p.drumTracks, p.melodyTrack].map(ring => ({ v: ring.volume, a: p.mix }));
  MOOD_KEYS.forEach(key => { p.surreal[key] = num(old.surreal?.[key], p.surreal[key]); });
  p.synthMode = VOICES.find(v => v === old.synthMode) ?? p.synthMode;
  p.rootNote = Math.round(num(old.rootNote, p.rootNote, 12, 96));
  if (old.scale && SCALES[old.scale]) p.scale = old.scale;
  p.tempo = setTempo(old.tempo, p.tempo);
  p.swing = num(old.swing, p.swing);
  p.masterVolume = num(old.masterVolume, p.masterVolume, 0.1);
  return p;
}
