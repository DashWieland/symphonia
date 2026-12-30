import type { PatternState, SurrealParams } from "./types";
import type { Measured } from "./measure";
import { clamp, inScale } from "./helpers";
import { MOOD_KEYS, moodsOn } from "./moods";
import { MELODY, POINTS, ringOf } from "./measure";
import { BAR } from "./presets";
import { stepSeconds } from "./schedule";

// The figure: nine rings around the body in the middle (body.ts). A flat dark tile is something to press. A shape in a
// ring's own colour (colour.ts) is what you placed, strong in the open ring and quieter in the others, and dim shapes are
// how loud each ring really is, measured from the sound. What's sounding flares nearly white. The chosen ring opens into
// its steps, and so does a mood, whose filled steps are the only ones it touches.
// Units run from -500 to 500 with the centre at 0,0. Angles are shares of a turn, starting at the top.

type Canvas = CanvasRenderingContext2D;
export type Colour = readonly number[];

export const TAU = Math.PI * 2;
export const INK: Colour = [232, 224, 208];
/** The page. It takes on the preset and the moods, so ask for it each time you draw. */
export let BG: Colour = [15, 14, 12];
export const setPage = (colour: Colour) => { BG = colour; };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const css = (c: Colour, alpha = 1) => `rgba(${c.join()},${alpha})`;
export const blend = (a: Colour, b: Colour, t: number): Colour => a.map((v, i) => Math.round(mix(v, b[i]!, t)));
/** A solid step between the page and the pale ink. Faint see-through ink comes out green, because its colour is rounded. */
export const tone = (t: number) => css(blend(BG, INK, t));
export const TONES = { cell: 0.055, strong: 0.1, over: 0.19, quiet: 0.62 };

export const HUB = 140;    // the body in the middle, inside every ring
export const INSIDE = HUB + 24;
export const SWELL = 24;
export const MOOD = 9; // rings from here on are the moods. They share one place, outside everything they act on

/** The melody's rows: every note of the scale that the ring has room for, at least an octave and a half. */
export function melodyRows(p: PatternState, also: number[] = []): number[] {
  const notes = [...p.melodyTrack.steps.filter(s => s.active).flatMap(s => s.notes), ...also];
  const low = notes.length ? Math.min(...notes) : p.rootNote + 12;
  const high = notes.length ? Math.max(...notes) : p.rootNote + 24;
  const room = Math.max(3, (19 - (high - low)) / 2);
  const rows: number[] = [];
  for (let m = Math.floor(low - room); m <= high + room; m++) if (inScale(p, m)) rows.push(m);
  return rows;
}

/** Which row a pitch sits on. Notes outside the scale fall between rows. */
export function rowOf(rows: number[], note: number): number {
  const j = rows.findIndex(q => q >= note);
  if (j < 0) return rows.length - 1;
  return j === 0 ? 0 : j - (rows[j]! - note) / (rows[j]! - rows[j - 1]!);
}

/** Where a ring sits: its inner radius, and how much room it has outside that. */
export type Place = readonly [radius: number, room: number];

/** Where every ring sits when `chosen` is open. Perc is innermost, the melody outermost, a mood outside that. */
export function places(chosen: number): Place[] {
  const out: Place[] = [];
  const inward = [7, 6, 5, 4, 3, 2, 1, 0];
  if (chosen >= MOOD) {
    inward.forEach((k, i) => { out[k] = [HUB + 28 + i * 15, 9]; });
    out[MELODY] = [290, 66];
    out[MOOD] = [374, 110];
    return out;
  }
  const melody = chosen === MELODY;
  const gap = melody ? 9.5 : 15;
  const small = melody ? 6.5 : 9.5;
  let r = HUB + 26;
  for (const k of inward) {
    if (k === chosen) {
      const room = 484 - 38 - r - k * gap - SWELL - 14;
      out[k] = [r + 4, room];
      r += room + SWELL + 14;
    } else {
      out[k] = [r, small];
      r += gap;
    }
  }
  out[MELODY] = melody ? [r + 10, 484 - SWELL - 6 - r - 10] : [r + 8, 484 - r - 8];
  out[MOOD] = [490, 0];
  return out;
}

/** What the moods do to the dim shapes, beyond what they already did to the sound itself. */
export interface Bend {
  drift: Float32Array; // Decay: the tape's own wobble
  fold: (height: number, i: number) => number; // Grotesque: loud peaks turn over
  read: (loud: Float32Array, i: number) => number; // Corrupt: readings stick
}

export function bend(p: PatternState, k: number, turn = 0): Bend {
  const n = ringOf(p, k).steps.length;
  const seconds = stepSeconds(p) * n;
  const steps = Array.from({ length: n }, (_, i) => moodsOn(p, turn * n + i, k).surreal);
  /** One mood all the way round, easing from step to step. */
  const round = (key: keyof SurrealParams) => Float32Array.from({ length: POINTS }, (_, i) => {
    const at = (i / POINTS) * n - 0.5;
    const from = Math.floor(at);
    return mix(steps[(from + n) % n]![key], steps[(from + 1) % n]![key], clamp((at - from - 0.35) / 0.3));
  });
  const [grotesque, decay, corrupt] = MOOD_KEYS.slice(0, 3).map(round) as [Float32Array, Float32Array, Float32Array];
  const wow = Math.max(1, Math.round(0.9 * seconds));
  const flutter = Math.round(6.7 * seconds);
  const stuck = 20;
  return {
    drift: decay.map((d, i) => d * (8 * Math.sin((i / POINTS) * TAU * wow) + 2.4 * d * Math.sin((i / POINTS) * TAU * flutter))),
    fold: (h, i) => {
      const g = grotesque[i]!;
      return g ? h * (1 - g) + g * Math.sin(((h * Math.PI) / 2) * (1 + g * 1.9)) : h;
    },
    read: (loud, i) => {
      const c = corrupt[i]!;
      return c ? mix(loud[i]!, loud[Math.floor(i / stuck) * stuck]!, clamp(c * 1.12) ** 1.7) : loud[i]!;
    },
  };
}

/** How tall a loudness is drawn. A tenth of it still shows, silence is flat. */
const height = (loud: number) => clamp((loud - 0.004) / 0.24, 0, 1.25) ** 0.66;
export const outline = (m: Measured, b: Bend) => Float32Array.from({ length: POINTS }, (_, i) => b.fold(height(b.read(m.loud, i)), i));

export const xy = (r: number, a: number): [number, number] => [Math.cos(a * TAU - TAU / 4) * r, Math.sin(a * TAU - TAU / 4) * r];
export const wrapPoint = (i: number) => ((i % POINTS) + POINTS) % POINTS;

interface SwellOptions {
  from?: number;
  to?: number;
  fill: string;
  line?: number; // tone of a thin line along the ring itself, 0 for none
}

/** How loud a ring is, as a shape that swells outward from radius R. */
export function swell(c: Canvas, h: Float32Array, R: number, room: number, drift: Float32Array, turn: number, { from = 0, to = POINTS, fill, line = 0 }: SwellOptions) {
  const point = (i: number, out: boolean) => {
    const w = wrapPoint(i);
    return xy(R + drift[w]! + (out ? h[w]! * room : 0), w / POINTS + turn);
  };
  const inside = () => { for (let i = from; i <= to; i += 2) c.lineTo(...point(i, false)); };
  if (line) {
    c.beginPath();
    inside();
    c.strokeStyle = tone(line);
    c.lineWidth = 1.2;
    c.stroke();
  }
  c.beginPath();
  for (let i = from; i <= to; i += 2) c.lineTo(...point(i, true));
  for (let i = to; i >= from; i -= 2) c.lineTo(...point(i, false));
  c.closePath();
  c.fillStyle = fill;
  c.fill();
}

/** Trace a piece of a ring of n steps, from step a to step b and from radius r0 to r1. */
export function piece(c: Canvas, a: number, b: number, r0: number, r1: number, n = BAR, gap = 0) {
  const A = (a / n) * TAU - TAU / 4;
  const B = (b / n) * TAU - TAU / 4;
  c.beginPath();
  c.arc(0, 0, r1, A + gap / r1, B - gap / r1);
  c.arc(0, 0, r0, B - gap / r0, A + gap / r0, true);
  c.closePath();
}

/** The same, with a gap as wide at the inside as at the outside, so steps read as cut from one band. */
export const tile = (c: Canvas, a: number, b: number, r0: number, r1: number, n = BAR, gap = 2.6) => piece(c, a, b, r0, r1, n, gap);
