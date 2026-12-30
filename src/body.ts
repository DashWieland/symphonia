import type { Colour } from "./figure";
import { BG, HUB, INK, TAU, blend, css, xy } from "./figure";
import { FLARE, MOODS, flesh } from "./colour";

// The body in the middle. Its skin is pulled out by the five moods, and every hit pushes on it from inside, at the place
// in the loop where the hit is, so the push runs round it as a wave. Each mood also changes how the skin behaves.

const N = 120;                             // points round the skin
const LOW = 68;
const HIGH = HUB - 12;
export const REACH = HIGH - LOW;           // how far a mood pulls the skin from nothing to full
const POLES = [0, 3, 2, 1, 4];             // which mood pulls where, going round from the top
const place = (mood: number) => POLES.indexOf(mood) / 5;
// The skin again and again, smaller and later, so it moves like something soft. Outside it, the same going out as ripples
const LAYERS = [1, 0.82, 0.65, 0.49, 0.34];
const SHADES = [0.84, 0.62, 0.46, 0.32, 0.2];
const RIPPLES = [16, 34, 54];
const FAINT = [0.2, 0.12, 0.06];
/** How hard and how broadly each ring pushes. Low drums push wide, the hat only prickles. */
const PUSH: [force: number, width: number][] = [
  [300, 0.085], [190, 0.05], [80, 0.018], [160, 0.04], [250, 0.07], [120, 0.022], [100, 0.03], [130, 0.034], [130, 0.05],
];

const off = new Float32Array(N);   // how far each point is from where the moods hold it
const speed = new Float32Array(N);
const late = LAYERS.map(() => new Float32Array(N).fill(LOW));
const after = RIPPLES.map(() => new Float32Array(N).fill(LOW));
const apart = (a: number, b: number) => Math.abs(((a - b + 1.5) % 1) - 0.5); // round the circle, in turns
const noise = (a: number, b: number) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** A ring sounds: push the skin out at this angle, as a share of a turn. */
export function push(ring: number, angle: number, loud: number) {
  const [force, width] = PUSH[ring]!;
  for (let i = 0; i < N; i++) speed[i]! += force * loud * Math.exp(-((apart(i / N, angle) / width) ** 2));
}

/** The mood whose part of the skin lies in this direction. */
export const moodAt = (angle: number) => POLES[Math.round(angle * 5) % 5]!;
/** How far (x, y) goes along the way that mood pulls. */
export const along = (mood: number, x: number, y: number) => { const [px, py] = xy(1, place(mood)); return x * px + y * py; };

/** Where the moods hold the skin, before anything pushes on it. */
function held(moods: number[], a: number, t: number, wind: number) {
  const q = a * 5;
  const i = Math.floor(q) % 5;
  const f = q - Math.floor(q);
  const s = f * f * (3 - 2 * f);
  const [grotesque, decay, corrupt, tension, dread] = moods as [number, number, number, number, number];
  let r = LOW + REACH * (moods[POLES[i]!]! * (1 - s) + moods[POLES[(i + 1) % 5]!]! * s);
  r += 2.2 * Math.sin(TAU * (a * 2 + t * 0.09)) + 1.6 * Math.sin(TAU * (a * 3 - t * 0.13));  // it breathes
  r += grotesque * (6 * Math.sin(TAU * (a * 9 + t * 0.05)) + 4 * Math.sin(TAU * (a * 14 - t * 0.07))); // lumps
  r += decay * 13 * Math.max(0, -Math.cos(TAU * a)) ** 3 * (1 + 0.3 * Math.sin(t * 0.8));      // sags
  r += dread * 6 * Math.sin(t * 0.55);                                                        // heaves
  r += corrupt * 17 * (noise(Math.floor(a * 26), Math.floor(t * 5)) - 0.5) * (noise(Math.floor(a * 26), Math.floor(t * 2.5) + 9) < 0.25 + 0.5 * corrupt ? 1 : 0); // breaks into blocks
  r -= tension * wind * 16 - tension * wind * 2.5 * Math.sin(TAU * (a * 30 + t * 9));         // clenches and shakes
  return r;
}

/** Move on by dt seconds. */
export function live(moods: number[], t: number, dt: number, wind: number, still: boolean) {
  const steps = Math.ceil(dt / 0.005);
  const h = dt / Math.max(1, steps);
  for (let n = 0; n < steps; n++) {
    for (let i = 0; i < N; i++) speed[i]! += h * (3600 * (off[(i + 1) % N]! + off[(i + N - 1) % N]! - 2 * off[i]!) - 170 * off[i]! - 5.5 * speed[i]!);
    for (let i = 0; i < N; i++) off[i]! += h * speed[i]!;
  }
  for (let i = 0; i < N; i++) {
    const r = Math.max(30, Math.min(HUB - 9, held(moods, i / N, still ? 0 : t, wind) + (still ? 0 : off[i]!)));
    late.forEach((layer, l) => { layer[i]! += (r - layer[i]!) * (still ? 1 : 1 - Math.exp(-dt * (34 / (1 + l * 1.5)))); });
    after.forEach((ripple, l) => { ripple[i]! += (r - ripple[i]!) * (still ? 1 : 1 - Math.exp(-dt * (9 / (1 + l)))); });
  }
}

/** Where to write a mood's name, just outside the body. */
export const nameAt = (mood: number) => xy(HUB + 46, place(mood));

export interface Look { on: boolean; grabbed: number | null; loud: number }

export function drawBody(c: CanvasRenderingContext2D, moods: number[], { on, grabbed, loud }: Look) {
  const colours = flesh(moods, LAYERS.length);
  const skin = (points: Float32Array, scale: number, more: number, fill: string) => {
    const spot = (i: number) => xy(Math.min(HUB, points[i % N]! * scale + more), i / N);
    c.beginPath();
    for (let i = 0; i <= N; i++) {
      const a = spot(i);
      const b = spot(i + 1);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as const;
      if (i) c.quadraticCurveTo(...a, ...mid);
      else c.moveTo(...mid);
    }
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  };
  for (let l = RIPPLES.length - 1; l >= 0; l--) skin(after[l]!, 1, RIPPLES[l]!, css(blend(BG, colours[0]!, FAINT[l]! * (1 + loud))));
  late.forEach((layer, l) => skin(layer, LAYERS[l]!, 0, css(blend(BG, blend(colours[l]!, FLARE, l ? 0 : loud * 0.4), Math.min(1, SHADES[l]! * (1 + loud * 0.25))))));
  // Where each mood has hold of the skin: longer the more of it there is
  c.lineCap = "butt";
  c.lineJoin = "round";
  MOODS.forEach((colour: Colour, m) => {
    const middle = Math.round(place(m) * N);
    const reach = Math.round(3 + 7 * moods[m]!);
    c.beginPath();
    for (let i = middle - reach; i <= middle + reach; i++) c.lineTo(...xy(late[0]![(i + N) % N]! + 1, i / N));
    c.lineWidth = grabbed === m ? 17 : 10;
    c.strokeStyle = css(grabbed === m ? blend(colour, FLARE, 0.35) : colour);
    c.stroke();
  });
  c.fillStyle = css(INK);
  c.beginPath();
  if (on) c.rect(-13, -13, 26, 26);
  else {
    c.moveTo(-11, -18);
    c.lineTo(20, 0);
    c.lineTo(-11, 18);
    c.closePath();
  }
  c.fill();
}
