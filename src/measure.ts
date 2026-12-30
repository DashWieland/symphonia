import type { DrumTrack, MelodyTrack, PatternState } from "./types";
import type { HeardNote } from "./player";
import { AudioEngine } from "./audio-engine";
import { BAR } from "./presets";
import { player, setRoom } from "./player";
import { EVERY_LENGTH, commonLength, stepSeconds, swingFraction } from "./schedule";

// The shape of the sound. Each ring is rendered by itself through the same engine with the same dice,
// so the picture is a measurement of what you are hearing.

export const POINTS = 1280; // measurements round one turn of a ring
export const MELODY = 8;    // the melody's number among the rings. The drums come before it
const RATE = 32000;

/** One turn of a ring, as it really sounds. */
export interface Measured {
  loud: Float32Array; // how loud it is at every point
  notes: { hz: number[]; at: number; length: number }[]; // what the melody played, as shares of the turn
}

export const ringOf = (p: PatternState, k: number): DrumTrack | MelodyTrack => (k === MELODY ? p.melodyTrack : p.drumTracks[k]!);

/** How many times a ring goes round before it sounds the same again. Once, unless some length is uneven.
 *  A placed glitch looks at what the other rings are playing, so then all their lengths count. */
export function turnsOf(p: PatternState, k: number): number {
  const size = ringOf(p, k).steps.length;
  const others = [...p.moodRings.filter(r => r.placed), ...(p.moodRings[2]!.placed ? [...p.drumTracks, p.melodyTrack] : [])];
  return others.reduce((steps, ring) => commonLength(steps, ring.steps.length), commonLength(BAR, size)) / size;
}

const wrap = (i: number, n: number) => ((i % n) + n) % n;

/** One clean stroke per hit: find where each hit starts, then smooth only between those places,
 *  so attacks stay sharp and the ripple of a low drum or a reverb doesn't show as noise. */
function strokes(peak: Float32Array, seconds: number): Float32Array {
  const N = peak.length;
  const at = (i: number) => wrap(i, N);
  const fall = Math.exp(-seconds / 0.03);
  const held = new Float32Array(N);
  let v = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < N; i++) held[i] = v = Math.max(peak[i]!, v * fall);

  const top = Math.max(...held);
  const isStart = new Uint8Array(N);
  const gap = Math.round(0.03 / seconds);
  const quiet = held.indexOf(Math.min(...held)); // begin where it's quietest, so a hit on beat one isn't cut in two
  let last = -gap;
  for (let q = 0; q < N; q++) {
    const i = q + quiet;
    const before = held[at(i - 3)]!;
    const now = Math.max(held[at(i)]!, held[at(i + 2)]!);
    if (now > before * 1.5 && now - before > top * 0.07 && i - last > gap) {
      isStart[at(i)] = 1;
      last = i;
    }
  }

  const out = new Float32Array(N);
  let since = 0;
  for (let i = 0; i < N * 2; i++) { // twice round, so the first hit knows how long ago the last one was
    const n = i % N;
    since = isStart[n] ? 0 : since + 1;
    const reach = Math.max(2, Math.min(0.16 / seconds, 0.012 / seconds + since * 0.7));
    let sum = 0, weight = 0;
    const add = (q: number, j: number) => {
      const w = Math.exp(-(((j / reach) * 2) ** 2));
      sum += held[q]! * w;
      weight += w;
    };
    for (let j = 0; j <= reach; j++) {
      add(at(n - j), j);
      if (isStart[at(n - j)]) break;
    }
    for (let j = 1; j <= reach && !isStart[at(n + j)]; j++) add(at(n + j), j);
    out[n] = sum / weight;
  }
  const starts = [...isStart.keys()].filter(i => isStart[i]);
  return starts.length ? settle(out, starts) : out;
}

/** After its attack a hit only ever fades: level out any later rise, then round off the corners. */
function settle(loud: Float32Array, starts: number[]): Float32Array {
  const N = loud.length;
  const out = loud.slice();
  starts.forEach((from, s) => {
    const length = wrap(starts[(s + 1) % starts.length]! - from, N) || N;
    const runs: [level: number, count: number][] = [];
    for (let i = 0; i < length; i++) {
      let run: [number, number] = [loud[(from + i) % N]!, 1];
      while (runs.length && run[0] > runs.at(-1)![0]) {
        const [level, count] = runs.pop()!;
        run = [(level * count + run[0] * run[1]) / (count + run[1]), count + run[1]];
      }
      runs.push(run);
    }
    const flat = runs.flatMap(([level, count]) => Array<number>(count).fill(level));
    for (let i = 0; i < length; i++) {
      const w = Math.min(i, 26, length - 1 - i);
      let sum = 0, weight = 0;
      for (let j = -w; j <= w; j++) {
        const g = 1 - (j / (w + 1)) ** 2;
        sum += flat[i + j]! * g;
        weight += g;
      }
      out[(from + i) % N] = sum / weight;
    }
  });
  return out;
}

/** Render one ring by itself, and return one turn of it. A muted ring still shows what it would sound like. */
export async function measure(whole: PatternState, k: number, turn = 0): Promise<Measured> {
  const pattern: PatternState = k === MELODY
    ? { ...whole, melodyTrack: { ...whole.melodyTrack, muted: false } }
    : { ...whole, drumTracks: whole.drumTracks.map((t, i) => (i === k ? { ...t, muted: false } : t)) };
  const { steps } = ringOf(pattern, k);
  if (!steps.some(s => s.active)) return { loud: new Float32Array(POINTS), notes: [] };

  const step = stepSeconds(pattern);
  const length = step * steps.length;
  const lead = 0.1;
  const from = lead + step * BAR; // a bar's run-up leaves its tail in the turn we measure
  const first = EVERY_LENGTH + turn * steps.length - BAR;
  const ctx = new OfflineAudioContext(1, Math.ceil((from + length + 0.03) * RATE), RATE);
  const engine = new AudioEngine();
  await engine.init(ctx);
  engine.setLoop(length);
  setRoom(engine, pattern);
  engine.setMasterVolume(pattern.masterVolume);
  engine.rack?.muteBed(); // Dread's drone belongs to no ring

  const heard: HeardNote[] = [];
  const play = player(engine, { only: k, heard: note => heard.push(note) });
  for (let i = 0; i < BAR + steps.length + 1; i++) play(pattern, first + i, lead + (i + swingFraction(pattern, first + i)) * step);

  const samples = (await ctx.startRendering()).getChannelData(0);
  const start = Math.round((from + 0.0185) * RATE); // the engine's own delay
  const hop = (length * RATE) / POINTS;
  const peak = Float32Array.from({ length: POINTS }, (_, i) => {
    let top = 0;
    for (let j = Math.floor(start + i * hop); j < Math.floor(start + (i + 1) * hop); j++) top = Math.max(top, Math.abs(samples[j] ?? 0));
    return top;
  });
  return {
    loud: strokes(peak, length / POINTS),
    notes: heard
      .filter(n => n.time >= from - 0.02 && n.time < from + length - 0.02)
      .map(n => ({ hz: n.hz, at: (n.time - from) / length, length: n.seconds / length })),
  };
}
