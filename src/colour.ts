import type { Colour } from "./figure";
import { blend } from "./figure";

// What the colours mean. Every drum has its own, a melody note's comes from its pitch, and every mood has its own. The body
// in the middle is the moods mixed, and the page is the preset's colour, pulled toward that mix the further the moods go.
// Whatever is sounding flares to nearly white.

export const FLARE: Colour = [255, 246, 228];
const DRUMS: Colour[] = [
  [214, 74, 50], //   kick
  [226, 118, 82], //  snare
  [220, 178, 62], //  hat
  [208, 88, 138], //  clap
  [140, 100, 208], // tom
  [92, 146, 196], //  rim
  [88, 178, 134], //  cymbal
  [190, 142, 98], //  perc
];
/** In the order of MOOD_KEYS: Grotesque, Decay, Corrupt, Tension, Dread. */
export const MOODS: Colour[] = [
  [204, 74, 88],
  [146, 110, 200],
  [84, 170, 116],
  [218, 160, 46],
  [98, 142, 176],
];
const HOME: Record<string, Colour> = {
  "Bosch Hellscape": [204, 40, 14],
  "Corrupted Nostalgia": [112, 78, 190],
  "Adult Swim Fever Dream": [30, 176, 96],
  "Cathedral of Flesh": [182, 72, 92],
  "VHS Purgatory": [66, 104, 204],
};
const PLAIN: Colour = [124, 116, 102];
const DARK: Colour = [10, 8, 8];

const hsl = (h: number, s: number, l: number): Colour => {
  const part = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [part(0), part(8), part(4)];
};
/** A pitch's colour. An octave is about half way round, so high and low notes never look alike. */
export const pitchTint = (note: number, root: number): Colour => hsl((((((note - root) / 24) * 280 + 165) % 360) + 360) % 360, 0.46, 0.6);

/** A ring's own colour. The melody has one for its button only: on the circle every note has the colour of its pitch. */
export const tint = (k: number): Colour => (k > 8 ? MOODS[k - 9]! : (DRUMS[k] ?? [94, 184, 184]));

/** The moods mixed. The strongest wins far more than its share, or two colours at once would be mud. */
export function mixed(moods: number[]): Colour {
  let all = 0.0004;
  const sum = PLAIN.map(v => v * 0.0004);
  moods.forEach((v, i) => {
    all += v ** 5;
    MOODS[i]!.forEach((q, j) => (sum[j]! += q * v ** 5));
  });
  const c = sum.map(v => v / all);
  const grey = (c[0]! + c[1]! + c[2]!) / 3;
  return c.map(v => Math.round(Math.max(20, Math.min(235, grey + (v - grey) * 1.35))));
}
/** The body from its skin to its core: the strongest mood outside, the next one inside as far as it comes close. */
export function flesh(moods: number[], layers: number): Colour[] {
  const [first, second] = moods.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v) as [{ v: number; i: number }, { v: number; i: number }];
  const skin = mixed(moods);
  const share = first.v ? (second.v / first.v) ** 1.5 : 0;
  return Array.from({ length: layers }, (_, l) => blend(skin, MOODS[second.i]!, share * Math.min(1, l / (layers - 2))));
}
/** The page behind everything. */
export function pageTint(preset: string, moods: number[]): Colour {
  const far = Math.max(...moods);
  const home = HOME[preset] ?? PLAIN;
  return blend(DARK, blend(home, mixed(moods), 0.55 * far * far), 0.1 + 0.06 * far);
}
