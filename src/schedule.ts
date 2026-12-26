import type { AudioEngine } from "./audio-engine";
import type { PatternState } from "./types";
import { DRUM_VOICES } from "./types";
import { midiToFreq } from "./helpers";
import { countSounds, heldSteps } from "./rings";

// One definition of when things happen and what plays, shared by live playback,
// WAV export and MIDI export.

/** Length of one step in seconds, before swing. */
export function stepSeconds(pattern: PatternState): number {
  return 60 / pattern.tempo / 4;
}

/** Steps until every ring that sounds is back where it started, on a bar line. */
export function loopSteps(pattern: PatternState): number {
  const divisor = (a: number, b: number): number => b === 0 ? a : divisor(b, a % b);
  return [...pattern.drumTracks, pattern.melodyTrack]
    .filter(ring => !ring.muted && countSounds(ring) > 0)
    .reduce((steps, ring) => steps * ring.steps.length / divisor(steps, ring.steps.length), pattern.stepsPerBar);
}

const MAX_EXPORT_BARS = 32;

/** Steps in an exported file. Rings can take hundreds of bars to meet again, so a file stops at 32. */
export function exportSteps(pattern: PatternState): number {
  return Math.min(loopSteps(pattern), MAX_EXPORT_BARS * pattern.stepsPerBar);
}

/** How late a step plays, as a fraction of a step. Every second step is pushed back.
 *  Visceral Tension tightens it by up to 40%. */
export function swingFraction(pattern: PatternState, step: number): number {
  if (step % 2 === 0) return 0;
  return pattern.swing * 0.33 * (1 - pattern.surreal.visceralTension * 0.4);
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

/** How wound up a bar is, 0 to 1, at `through` (also 0 to 1). More tension starts it earlier. */
export function windAt(through: number, tension: number): number {
  if (tension <= 0) return 0;
  const length = 0.25 + 0.75 * tension;
  return Math.max(0, (through - (1 - length)) / length);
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
 *  start and keeps climbing: each ring wraps it at its own length, the moods wrap it at the bar. */
export function scheduleStep(engine: AudioEngine, pattern: PatternState, count: number, time: number) {
  const { surreal, melodyTrack, stepsPerBar } = pattern;
  const step = count % stepsPerBar;
  const { digitalCorruption, visceralTension, grotesqueness, institutionalDecay, cosmicDread } = surreal;
  const seconds = stepSeconds(pattern);
  const chance = (probability: number) => probability > 0 && engine.random() < probability;
  const pick = (options: readonly number[]) => options[Math.floor(engine.random() * options.length)]!;

  // Visceral Tension: every bar winds up and lets go on beat one, with no dice involved.
  // The slider sets how early it starts, from the last beat to the whole bar, and how far it goes
  const wind = windAt(step / Math.max(1, stepsPerBar - 1), visceralTension);
  engine.playStep(time, seconds, step, wind, midiToFreq(pattern.rootNote));

  // Digital Corruption: the machine misreads. It loses its place and plays the last step again,
  // stutters, drops hits, reaches for the wrong drum and lands on the wrong octave
  // Beat one always survives and the other beats mostly do, so there is still a groove to break
  const misread = digitalCorruption * (step === 0 ? 0 : step % 4 === 0 ? 0.4 : 1);
  const reading = chance(misread * 0.25) ? count - 1 : count;
  // Tension's rolls: twos, then fours, as it tightens
  const strain = wind * visceralTension;
  const rolls = strain > 0.7 ? 4 : strain > 0.3 ? 2 : 1;
  // Grotesqueness: hits and notes grow an extra limb
  const limb = grotesqueness * 0.5;
  // Institutional Decay: hits come out worn, each by a different amount
  const worn = () => institutionalDecay > 0 ? 1 - engine.random() * institutionalDecay * 0.75 : 1;
  // Cosmic Dread: each drum hit drifts by up to 6ms either way
  const driftRange = cosmicDread * 0.012;

  pattern.drumTracks.forEach((track, i) => {
    const hit = track.steps[reading % track.steps.length];
    const voice = chance(misread * 0.2) ? DRUM_VOICES[Math.floor(engine.random() * DRUM_VOICES.length)] : DRUM_VOICES[i];
    if (track.muted || !hit?.active || !voice) return;
    if (chance(misread * 0.15)) return;
    const drift = driftRange > 0 ? (engine.random() - 0.5) * driftRange : 0;
    const velocity = hit.velocity * track.volume * worn();
    for (const { at, level } of stutter(engine, misread * 0.45, rolls)) {
      engine.playDrum(voice.voice, velocity * level, hit.accent, Math.max(0, time + drift + at * seconds));
    }
    if (chance(limb)) engine.playDrum(voice.voice, velocity * 0.8, false, time + drift + pick([0.33, 0.5, 0.67]) * seconds);
  });

  const noteAt = reading % melodyTrack.steps.length;
  const note = melodyTrack.steps[noteAt];
  if (melodyTrack.muted || !note?.active || note.tie || note.notes.length === 0) return;

  const duration = seconds * heldSteps(melodyTrack.steps, noteAt) * 0.9 * (1 - visceralTension * 0.5); // Tension clenches held notes

  let notes = note.notes;
  if (chance(misread * 0.35)) {
    const jump = pick([12, -12, 19, 7]);
    notes = notes.map(n => n + jump);
  }
  if (chance(limb)) notes = [...notes, notes[0]! + pick([1, 6, 13, -1])];

  const glideTo = note.slide ? nextPitches(pattern, noteAt)?.map(midiToFreq) ?? null : null;
  const velocity = note.velocity * melodyTrack.volume * worn();
  const repeats = stutter(engine, misread * 0.45, rolls);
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
