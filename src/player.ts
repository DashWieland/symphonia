import type { AudioEngine } from "./audio-engine";
import type { PatternState } from "./types";
import { diceFor, midiToFreq } from "./helpers";
import { SHARED, amounts, isOwn, moodsOn, ownRings } from "./moods";
import { scheduleStep, stepSeconds } from "./schedule";
import { voiced } from "./voice";

// Plays a pattern one step at a time, the same way every time. The dice are fixed, so what is drawn is a
// measurement of what is heard, and a file sounds like the loop it came from.

// Of the first 1,500, the one that brings the moods closest to their average on every preset. A bar is only 16 steps, so luck shows
const SEED = 929;
const [RING, SOUND, STEP] = [1, 2, 3]; // what the dice are for

/** A note as it was finally played, with everything the moods did to it. */
export interface HeardNote {
  hz: number[];
  seconds: number;
  level: number;
  time: number;
}

/** The parts of the moods that can't change from step to step. Call after changing them. */
export function setRoom(engine: AudioEngine, pattern: PatternState) {
  engine.setRoom(pattern.surreal, ownRings(pattern).map(ring => [ring, amounts(pattern, ring)]));
}

interface PlayerOptions {
  only?: number;                      // let a single ring through
  heard?: (note: HeardNote) => void;  // told about every note the melody plays
  reroll?: number;                    // roll other dice on every bar, starting from this seed. Only for measuring what the moods do on average
}

/** Take over an engine. Returns a function that schedules one step at an exact audio time. */
export function player(engine: AudioEngine, { only, heard, reroll }: PlayerOptions = {}) {
  let ring = SHARED;
  let calls = 0;
  let voice: readonly number[] = [];
  const allowed = () => only === undefined || only === ring;
  /** Give every sound dice of its own, so one that is left out changes nothing for the rest. */
  const steady = <A extends unknown[]>(play: (...args: A) => void) => (...args: A) => {
    const dice = engine.random;
    calls++;
    if (allowed()) {
      engine.random = diceFor(SEED, SOUND, calls);
      play(...args);
    }
    engine.random = dice;
  };
  engine.playDrum = steady(engine.playDrum.bind(engine));
  const playNotes = steady(voiced(engine, engine.playNotes.bind(engine), () => voice));
  engine.playNotes = (hz, seconds, level, glide, time, mode) => {
    if (time !== undefined) heard?.({ hz, seconds, level, time });
    playNotes(hz, seconds, level, glide, time, mode);
  };

  return (pattern: PatternState, count: number, time: number) => {
    const step = count % pattern.stepsPerBar;
    const seconds = stepSeconds(pattern);
    const bar = Math.floor(count / pattern.stepsPerBar);
    const roll = step + (reroll === undefined ? 0 : ((reroll + bar) % 1000) * 64);
    voice = pattern.voice;
    scheduleStep(engine, pattern, count, time, k => {
      const own = isOwn(pattern, k);
      const now = moodsOn(pattern, count, k);
      ring = k;
      if (k === SHARED || only === undefined || only === k) {
        if (k === SHARED || own) engine.placeMoods(now.surreal, time - 0.012, k);
        engine.useRing(own ? k : SHARED, now.surreal, now.wind);
        if (own) {
          engine.random = diceFor(SEED, STEP, roll, k);
          engine.playStep(time, seconds, step, now.wind, midiToFreq(pattern.rootNote));
        }
      }
      // Every ring has its own dice on every step, so changing one leaves the rest alone
      calls = roll * 1000 + (k + 1) * 50;
      engine.random = diceFor(SEED, RING, roll, k);
      return now;
    });
    engine.useRing(SHARED, moodsOn(pattern, count).surreal, 0);
  };
}
