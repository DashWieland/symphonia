import type { AudioEngine } from "./audio-engine";
import type { PatternState } from "./types";
import { DRUM_VOICES } from "./types";
import { midiToFreq } from "./helpers";
import type { Placed } from "./moods";
import { SHARED, moodsOn } from "./moods";
import { countSounds, heldSteps } from "./rings";

// One definition of when things happen and what plays, shared by live playback,
// WAV export and MIDI export.

/** Length of one step in seconds, before swing. */
export function stepSeconds(pattern: PatternState): number {
  return 60 / pattern.tempo / 4;
}

/** The smallest number that both divide. */
export function commonLength(a: number, b: number): number {
  const divisor = (x: number, y: number): number => y === 0 ? x : divisor(y, x % y);
  return (a * b) / divisor(a, b);
}

/** Steps until every ring that sounds, and every placed mood, is back where it started, on a bar line. */
export function loopSteps(pattern: PatternState): number {
  return [
    ...[...pattern.drumTracks, pattern.melodyTrack].filter(ring => !ring.muted && countSounds(ring) > 0),
    ...pattern.moodRings.filter(ring => ring.placed && ring.steps.some(s => s.active)),
  ].reduce((steps, ring) => commonLength(steps, ring.steps.length), pattern.stepsPerBar);
}

const MAX_EXPORT_BARS = 32;
/** Divides by every ring length from 2 to 16, so adding it to a step count changes nothing. */
export const EVERY_LENGTH = 720720;

/** Steps in an exported file. Rings can take hundreds of bars to meet again, so a file stops at 32. */
export function exportSteps(pattern: PatternState): number {
  return Math.min(loopSteps(pattern), MAX_EXPORT_BARS * pattern.stepsPerBar);
}

/** How late a step plays, as a fraction of a step. Every second step is pushed back.
 *  Visceral Tension tightens it by up to 40%. */
export function swingFraction(pattern: PatternState, step: number): number {
  if (step % 2 === 0) return 0;
  return pattern.swing * 0.33 * (1 - moodsOn(pattern, step).surreal.visceralTension * 0.4);
}

/** Pitches of the next note that sounds after `step`, looping round the bar. */
function nextPitches(pattern: PatternState, step: number): number[] | null {
  const steps = pattern.melodyTrack.steps;
  for (let i = 1; i < steps.length; i++) {
    const next = steps[(step + i) % steps.length];
    if (next?.active && !next.tie && next.notes.length > 0) return next.notes;
  }
  return null;
}

/** What a mood did to one ring on one step. The picture breaks in the same place, in the same way. */
export interface Break {
  ring: number;
  kind: "stutter" | "drop" | "again" | "swap" | "limb" | "leap";
  amount: number; // how many repeats, how many steps back, which drum instead, how late the extra hit is, or how many semitones
  count: number;
  time: number;
}

/** Repeats of one hit or note, squeezed into its step: how late each is, as a fraction of the step, and how loud.
 *  `rolls` always happen, a random stutter only by `chance`. */
function stutter(engine: AudioEngine, chance: number, rolls: number): { at: number; level: number }[] {
  const stuttered = chance > 0 && engine.random() < chance;
  const count = Math.max(rolls, stuttered ? 2 + Math.floor(engine.random() * 3) : 1);
  if (count === 1) return [{ at: 0, level: 1 }];
  return Array.from({ length: count }, (_, i) => ({ at: i / count, level: 0.55 + 0.45 * ((i + 1) / count) }));
}

/** Schedule everything on one step at an exact audio time. `count` is the number of steps since the
 *  start and keeps climbing: each ring wraps it at its own length, the moods wrap it at the bar.
 *  `moodsFor` is asked for each ring's moods just before that ring plays, and first for the moods they share. */
export function scheduleStep(
  engine: AudioEngine, pattern: PatternState, count: number, time: number,
  moodsFor: (ring: number) => Placed = ring => moodsOn(pattern, count, ring),
) {
  const { melodyTrack, stepsPerBar } = pattern;
  const step = count % stepsPerBar;
  const seconds = stepSeconds(pattern);
  const chance = (probability: number) => probability > 0 && engine.random() < probability;
  const pick = (options: readonly number[]) => options[Math.floor(engine.random() * options.length)]!;

  const broke = (ring: number, kind: Break["kind"], amount = 1) => engine.broke?.({ ring, kind, amount, count, time });
  const behind = (from: number, n: number) => (((count - from) % n) + n) % n;

  const shared = moodsFor(SHARED);
  const slip = engine.random(); // one roll for losing the place, so rings that lose it lose it together
  engine.playStep(time, seconds, step, shared.wind, midiToFreq(pattern.rootNote));

  const playing = (at: number) => [...pattern.drumTracks, melodyTrack].filter(ring => !ring.muted)
    .map(ring => ring.steps[((at % ring.steps.length) + ring.steps.length) % ring.steps.length]!)
    .map(s => s.active && !("tie" in s && s.tie));
  const drumsHere = pattern.drumTracks.some(t => !t.muted && t.steps[count % t.steps.length]?.active);
  const melodyHere = melodyTrack.steps[count % melodyTrack.steps.length];
  const noteHere = !melodyTrack.muted && !!melodyHere?.active && !melodyHere.tie;
  let earlier = count; // the last step that played anything
  for (let back = 1; back <= stepsPerBar; back++) {
    if (!playing(count - back).some(Boolean)) continue;
    earlier = (((count - back) % EVERY_LENGTH) + EVERY_LENGTH) % EVERY_LENGTH;
    break;
  }

  /** What one ring's moods do to what it plays on this step. */
  const reading = ({ surreal, wind, glitch, limb: grown }: Placed) => {
    const { digitalCorruption, visceralTension, grotesqueness, institutionalDecay, cosmicDread } = surreal;
    // Digital Corruption: the machine misreads. It loses its place and plays the last step again,
    // stutters, drops hits, reaches for the wrong drum and lands on the wrong octave
    // Beat one always survives and the other beats mostly do, so there is still a groove to break
    // Placed on this step, it isn't left to chance: this glitch happens
    const misread = glitch ? 0 : digitalCorruption * (step === 0 ? 0 : step % 4 === 0 ? 0.4 : 1);
    // On an empty step there is nothing to break, so it grabs the last thing that played
    const again = glitch ? glitch.kind === 3 || !(drumsHere || noteHere) : false;
    // Tension's rolls: twos, then fours, as it tightens
    const strain = wind * visceralTension;
    const rolls = strain > 0.7 ? 4 : strain > 0.3 ? 2 : 1;
    return {
      misread,
      at: again ? earlier : slip < misread * 0.25 ? count - 1 : count,
      swap: glitch && ((glitch.kind === 4 && drumsHere) || (glitch.kind === 5 && !noteHere)),
      leap: glitch && ((glitch.kind === 5 && noteHere) || (glitch.kind === 4 && !drumsHere)),
      repeat: () => {
        if (!glitch || glitch.kind >= 3) return stutter(engine, misread * 0.45, rolls);
        const times = glitch.kind + 2;
        return Array.from({ length: times }, (_, i) => ({ at: i / times, level: i ? 0.25 + 0.75 * glitch.amount : 0.9 }));
      },
      // Grotesqueness: hits and notes grow an extra limb
      limb: grown !== undefined ? (grown > 0 ? 1 : 0) : grotesqueness * 0.5,
      limbLevel: grown !== undefined ? 0.85 * Math.sqrt(grown) : 0.8,
      // Institutional Decay: hits come out worn, each by a different amount
      worn: () => institutionalDecay > 0 ? 1 - engine.random() * institutionalDecay * 0.75 : 1,
      // Cosmic Dread: each drum hit drifts by up to 6ms either way
      drift: () => cosmicDread > 0 ? (engine.random() - 0.5) * cosmicDread * 0.012 : 0,
      clench: 1 - visceralTension * 0.5, // Tension clenches held notes
    };
  };

  pattern.drumTracks.forEach((track, i) => {
    if (track.muted) return;
    const { misread, at: from, swap, repeat, limb, limbLevel, worn, drift: drifting } = reading(moodsFor(i));
    const hit = track.steps[from % track.steps.length];
    const voice = swap ? DRUM_VOICES[(i + 1 + Math.floor(engine.random() * (DRUM_VOICES.length - 1))) % DRUM_VOICES.length]
      : chance(misread * 0.2) ? DRUM_VOICES[Math.floor(engine.random() * DRUM_VOICES.length)]
      : DRUM_VOICES[i];
    if (!hit?.active || !voice) return;
    if (chance(misread * 0.15)) return broke(i, "drop");
    if (behind(from, track.steps.length)) broke(i, "again", behind(from, track.steps.length));
    if (voice !== DRUM_VOICES[i]) broke(i, "swap", DRUM_VOICES.indexOf(voice));
    const drift = drifting();
    const velocity = hit.velocity * track.volume * worn();
    const repeats = repeat();
    if (repeats.length > 1) broke(i, "stutter", repeats.length);
    for (const { at, level } of repeats) {
      engine.playDrum(voice.voice, velocity * level, hit.accent, Math.max(0, time + drift + at * seconds));
    }
    if (chance(limb)) {
      const late = pick([0.33, 0.5, 0.67]);
      broke(i, "limb", late);
      engine.playDrum(voice.voice, velocity * limbLevel, false, time + drift + late * seconds);
    }
  });

  if (melodyTrack.muted) return;
  const { misread, at: from, leap, repeat, limb, worn, clench } = reading(moodsFor(pattern.drumTracks.length));
  const noteAt = from % melodyTrack.steps.length;
  const note = melodyTrack.steps[noteAt];
  if (!note?.active || note.tie || note.notes.length === 0) return;

  const duration = seconds * heldSteps(melodyTrack.steps, noteAt) * 0.9 * clench;

  if (behind(from, melodyTrack.steps.length)) broke(pattern.drumTracks.length, "again", behind(from, melodyTrack.steps.length));
  let notes = note.notes;
  if (leap || chance(misread * 0.35)) {
    const jump = pick([12, -12, 19, 7]);
    broke(pattern.drumTracks.length, "leap", jump);
    notes = notes.map(n => n + jump);
  }
  if (chance(limb)) {
    broke(pattern.drumTracks.length, "limb", 0.12);
    notes = [...notes, notes[0]! + pick([1, 6, 13, -1])];
  }

  const glideTo = note.slide ? nextPitches(pattern, noteAt)?.map(midiToFreq) ?? null : null;
  const velocity = note.velocity * melodyTrack.volume * worn();
  const repeats = repeat();
  if (repeats.length > 1) broke(pattern.drumTracks.length, "stutter", repeats.length);
  const short = (seconds / repeats.length) * 0.8;
  repeats.forEach(({ at, level }, i) => {
    const last = i === repeats.length - 1; // the last repeat holds for whatever is left of the note
    engine.playNotes(
      notes.map(midiToFreq),
      !last ? short : repeats.length > 1 ? Math.max(short, duration - at * seconds) : duration,
      velocity * level,
      last ? glideTo : null,
      time + at * seconds,
      pattern.synthMode,
    );
  });
}
