import type { DrumTrack, MelodyStep, MelodyTrack, MoodRing, Own, PatternState, SynthMode } from "./types";
import type { Bend, Colour, Place } from "./figure";
import type { LoopSet, SmallPattern } from "./pattern-text";
import type { Measured } from "./measure";
import { DRUM_VOICES, SCALES, SCALE_NAMES } from "./types";
import { AudioEngine } from "./audio-engine";
import { between, forgetSpare, newFeel, rollDrum, rollEffects, rollMelody, rollPlaces } from "./dice";
import { downloadBlob, exportMidi, exportWav } from "./export-utils";
import {
  BG,
  HUB,
  INK,
  INSIDE,
  MOOD,
  SWELL,
  TAU,
  TONES,
  bend,
  blend,
  css,
  melodyRows,
  outline,
  piece,
  places,
  rowOf,
  setPage,
  swell,
  tile,
  tone,
  wrapPoint,
  xy,
} from "./figure";
import { REACH, along, drawBody, live, moodAt, nameAt, push } from "./body";
import { FLARE, pageTint, pitchTint, tint } from "./colour";
import { NOTE_NAMES, clamp, freqToMidi, inScale, midiToFreq, noteName } from "./helpers";
import { MELODY, POINTS, measure, turnsOf } from "./measure";
import { GLITCHES, MOOD_KEYS, amounts, follow, isOwn, moodsAnywhere, moodsOn, ownRings } from "./moods";
import { SCENES, grow, knownPreset, packSet, shrink, unpackSet } from "./pattern-text";
import { player, setRoom } from "./player";
import { PRINTS, dotted, printer, screenOf } from "./print";
import { BAR, PRESETS, applyPreset } from "./presets";
import { MIN_RING, resizeRing, spreadRing, turnRing } from "./rings";
import type { Break } from "./schedule";
import { commonLength, stepSeconds, swingFraction } from "./schedule";
import type { Work } from "./store";
import { deleteLoop, keepWork, listLoops, loadWork, saveLoop } from "./store";
import { decodeLink, encodeLink, isLoopLink } from "./url-sharing";
import { VOICE, voiced } from "./voice";

// The whole screen. The page itself is index.html; this fills it in and answers every press.
//
// Rings go by number: 0 to 7 are the drums, 8 is the melody, and 9 to 13 are the moods, which open on the circle
// like any other ring. Change the pattern only after calling `mark`, or Undo won't know about it, and call `edited`
// (or `refresh`) when done.

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
const all = <T extends HTMLElement = HTMLButtonElement>(selector: string, within: ParentNode = document) =>
  Array.from(within.querySelectorAll<T>(selector));

/** A button by its id. Every id that isn't something else is one. */
const btn = (id: string) => $<HTMLButtonElement>(id);
const pressed = (el: Element, on: boolean) => el.setAttribute("aria-pressed", String(on));
/** The space bar and arrows belong to the instrument, not to whatever was touched last. */
const letGoOfKeys = () => (document.activeElement as HTMLElement | null)?.blur();

const cv = $<HTMLCanvasElement>("fig");
const c = cv.getContext("2d")!;
const TOUCH = matchMedia("(hover:none)").matches;
const PRESS = TOUCH ? "Tap" : "Click";
const HELP = [
  `${PRESS} a step to switch it on or off. Drag it outward for louder. Bright is what you placed, dim is what you hear.`,
  `${PRESS} to add a note or take it off. Drag in or out for pitch, sideways to hold. More rows on one step make a chord.`,
];
const DRUM_NAMES = ["Kick", "Snare", "Hat", "Clap", "Tom", "Rim", "Cymbal", "Perc"]; // in the order of DRUM_VOICES
const MOOD_NAMES = ["Grotesque", "Decay", "Corrupt", "Tension", "Dread"];
const label = (k: number) => (k >= MOOD ? MOOD_NAMES[k - MOOD]! : k === MELODY ? "Melody" : DRUM_NAMES[k]!);
const PADS = [7, 8, 9, 4, 5, 6, 1, 2, 3]; // laid out like a number pad
const KEYBED = "ASDFGHJK";
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const MODES: [SynthMode, string][] = [
  ["subtractive", "Analog"],
  ["fm", "FM"],
  ["pluck", "Pluck"],
];
const ABCD = "ABCD"; // the scenes
const KEPT_STEPS = 15; // undo steps that survive closing the page

/** A step of any kind of ring. Only ask one for what its kind has: a drum's step has no notes. */
interface AnyStep {
  active: boolean;
  velocity: number;
  accent: boolean;
  tie: boolean;
  slide: boolean;
  notes: number[];
  glitch: number;
}
interface AnyRing {
  steps: AnyStep[];
  spare?: AnyStep[];
  muted: boolean;
  volume: number;
  placed: boolean;
}
/** For each ring, the hits that `fewer` took off, so `more` can put them back. */
type Gone = { i: number; step: AnyStep }[][][];
interface Keepsake {
  p: PatternState;
  gone: Gone;
  preset: string;
  beat: boolean;
}
/** The turns of each ring that have been measured already. */
type Seen = Map<number, Measured>[];
interface OpenScene {
  p: PatternState;
  preset: string;
  gone: Gone;
  past: Keepsake[];
  seen: Seen;
}
/** Where the pointer is on the circle. Step -1 is the middle. */
interface Spot {
  x: number;
  y: number;
  r: number;
  px: number;
  reach: number;
  i: number;
  row: number;
}
interface Drag {
  id: number;
  i: number;
  r: number;
  px: number;
  x: number;
  y: number;
  was: boolean;
  last: number;
  from: number;
  moved?: "level" | "sweep" | "long" | "pitch";
  say?: string;
  m: number;
  row: number;
  all: boolean;
  long: number;
  grip: number;
  travel: number;
  extra: boolean; // the melody's
}
/** A note or hit played while recording, waiting for its step to pass. */
interface Tap {
  k: number;
  m?: number;
  n: number;
  hold?: number;
  byArp?: boolean;
}

let p: PatternState; // the open scene's pattern
let rows: number[] = []; // the melody's rows on the circle, as notes
let shapes: { h: Float32Array; to: Float32Array }[] = []; // each ring's outline, as drawn and as it's becoming
let sounds: Measured[] = [];
let sel = 0; // the open ring
let pick: number | null = null; // the picked step
let over: (Partial<Spot> & { i: number }) | null = null;
let drag: Drag | null = null;
let turn: number[] = Array(14).fill(0); // how far each ring still is from where it's turning to
let dirty = true; // whether the circle needs drawing again
let latest: number[] = Array(9).fill(0);
const later: Record<string, number> = {};
let seen: Seen = ALL.map(() => new Map());
const turnShown: number[] = Array(9).fill(0);
let gone: Gone = [];
let past: Keepsake[] = [];
let undone: Keepsake[] = [];
let rec = false;
let waiting: Tap[] = [];
let base = 60; // the lowest note key
let place: Place[] = places(sel); // where the rings are drawn, on the way to `aim`
let aim = place;
let warp: Bend[] = [];
let who = 0; // the last ring picked, the one the sliders move when they aren't moving all
let scope: "all" | "one" = "all";
let solo: { k: number; was: boolean[] } | null = null;

const moods = () => MOOD_KEYS.map(m => p.surreal[m]);
/** What the body shows: the same amounts as the sliders beside it, for every ring or only the picked one. */
const pulls = () => MOOD_KEYS.map((_, q) => knob(q));
const slot = () => Math.min(sel, MOOD);
const track = (k = sel) => (k >= MOOD ? p.moodRings[k - MOOD] : k === MELODY ? p.melodyTrack : p.drumTracks[k]) as unknown as AnyRing;
const size = (k = sel) => track(k).steps.length;
const at = (i: number, k = sel) => ((i % size(k)) + size(k)) % size(k);
/** Put another ring in the place of one. */
const swap = (k: number, r: AnyRing) => {
  if (k >= MOOD) p.moodRings[k - MOOD] = r as unknown as MoodRing;
  else if (k === MELODY) p.melodyTrack = r as unknown as MelodyTrack;
  else p.drumTracks = p.drumTracks.map((t, q) => (q === k ? (r as unknown as DrumTrack) : t));
};

const RATES: [string, number][] = [
  ["1/4", 4],
  ["1/8", 2],
  ["1/8T", 4 / 3],
  ["1/16", 1],
  ["1/16T", 2 / 3],
  ["1/32", 0.5],
]; // steps between notes
const ORDERS = ["Off", "Up", "Down", "Both", "Random", "Played"];
const arp = { order: "Off", rate: 3, octaves: 1, chord: 1, length: 0.6, latch: false };
type Arp = typeof arp;
const down = new Map<string, number>(); // the note keys held, or latched

const STRIP = '<svg class="strip" viewBox="0 0 160 12" preserveAspectRatio="none" aria-hidden="true"></svg>';
$("preset").innerHTML = PRESETS.map(q => `<option value="${q.name}">${q.name === "Blank Canvas" ? "Empty" : q.name}</option>`).join("");
$("root").innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join("");
$("scale").innerHTML = Object.entries(SCALE_NAMES)
  .map(([k, n]) => `<option value="${k}">${n}</option>`)
  .join("");
$("scenes").innerHTML = [...ABCD]
  .map((l, i) => `<button data-scene="${i}" title="Go to scene ${l}. Hold to copy this one there."><b>${l}</b>${STRIP}<i></i></button>`)
  .join("");
$("moods").innerHTML = ["Loud", ...MOOD_NAMES]
  .map((n, j) => {
    const i = j - 1;
    return `<div${j ? ` style="--c:${css(tint(MOOD + i))}"` : ""}>${j ? `<button data-k="${MOOD + i}" id="r${MOOD + i}" title="Open ${n} on the circle and choose the steps it acts on."><span>${n}</span>${STRIP}</button>` : `<span class="name">${n}</span>`}<div class="slide"><input id="m${i}" type="range" min="0" max="100" aria-label="How much ${n}"><b id="t${i}"></b></div><output id="o${i}"></output></div>`;
  })
  .join("");
$("orders").innerHTML = ORDERS.map(o => `<button data-o="${o}">${o}</button>`).join("");
$("rate").innerHTML = RATES.map(([n], i) => `<option value="${i}">${n}</option>`).join("");
$("voice").innerHTML += VOICE.map((n, i) => `<label>${n}<input id="v${i}" type="range" min="0" max="100"></label>`).join("");
$("modes").innerHTML = MODES.map(([m, n]) => `<button data-m="${m}">${n}</button>`).join("");
$("rings").innerHTML = PADS.map(
  n =>
    `<div class="pad" style="--c:${css(tint(n - 1))}"><button data-k="${n - 1}" id="r${n - 1}"><span>${label(n - 1)}</span>${STRIP}<u></u><kbd>${n}</kbd></button><button data-mute="${n - 1}" id="q${n - 1}" aria-label="Mute ${label(n - 1)}" title="Mute. Hold to hear it alone.">M</button></div>`,
).join("");
$("prints").innerHTML = PRINTS.map((n, i) => `<button data-p="${i}"><i style="background-image:url(${dotted(i, 0.85)})"></i>${n}</button>`).join("");
$("keys").innerHTML = [...KEYBED].map((l, i) => `<button data-i="${i}"><span></span><kbd>${l}</kbd></button>`).join("");

/** Measure rings again and reshape them. Each ring keeps only its newest answer. */
async function remeasure(rings: number[]) {
  const q = structuredClone(p),
    ids = rings.map(k => {
      seen[k]!.clear();
      return ++latest[k]!;
    });
  const one = async (k: number, i: number) => {
    if (latest[k] !== ids[i]) return;
    const t = turnNow(k),
      m = await measure(q, k, t);
    if (latest[k] === ids[i]) {
      seen[k]!.set(t, m);
      show(k, t);
    }
  };
  if (!on) return void (await Promise.all(rings.map(one))); // while the beat plays, take turns, so drawing never holds up the sound
  for (const [i, k] of [...rings.entries()].sort((a, b) => Number(b[1] === sel) - Number(a[1] === sel))) {
    await one(k, i);
    await new Promise(r => setTimeout(r, 4));
  }
}
/** Which time round a ring is on, counting only as far as it takes to repeat. */
const turnNow = (k: number) => (on && heardAt() > 0 ? Math.floor(heardAt() / size(k)) % turnsOf(p, k) : 0);
function show(k: number, t: number) {
  sounds[k] = seen[k]!.get(t)!;
  turnShown[k] = t;
  warp[k] = bend(p, k, t);
  shape(k);
}
const nap = (ms: number) => new Promise(r => setTimeout(r, ms));
let looking = false;
/** Rings of uneven lengths sound different each time round, so while they play, draw the turns ahead of time. Then the other scenes. */
async function ahead() {
  if (looking) return;
  looking = true;
  try {
    while (on) {
      let job: [PatternState, Map<number, Measured>, number, number] | undefined;
      for (let far = 1; far < 5 && !job; far++)
        for (const k of ALL) {
          const n = turnsOf(p, k),
            t = (turnNow(k) + far) % n;
          if (n > 1 && !seen[k]!.has(t)) {
            job = [p, seen[k]!, k, t];
            break;
          }
        }
      if (!job)
        for (const i of [queued ?? 0, 0, 1, 2, 3]) {
          const s = i === cur ? null : scenes[i];
          const k = s ? ALL.find(q => !s.seen[q]!.has(0)) : undefined;
          if (s && k !== undefined) {
            job = [s.p, s.seen[k]!, k, 0];
            break;
          }
        }
      if (!job) {
        await nap(80);
        continue;
      }
      const [q, into, k, t] = job,
        id = latest[k],
        m = await measure(structuredClone(q), k, t);
      if (into !== seen[k] || latest[k] === id) {
        into.set(t, m);
        if (into.size > 60) into.delete(into.keys().next().value!);
      }
      await nap(6);
    }
  } finally {
    looking = false;
  }
}
function shape(k: number) {
  const to = outline(sounds[k]!, warp[k]!);
  shapes[k] = { h: shapes[k]?.h ?? to.map(() => 0), to };
  dirty = true;
}
const soon = (rings: number[], wait = 60) => {
  const key = rings.join();
  clearTimeout(later[key]);
  later[key] = setTimeout(() => remeasure(rings), wait);
};

// ---- sound ----
const engine = new AudioEngine();
let on = false;
let flowing = false; // came straight from another scene, so there's no lead-in
let timer = 0;
let next = 0; // the step to set up next
let grid = 0; // when that step falls, before swing
let begun = 0; // when step 0 fell
let step: ReturnType<typeof player>;
/** The engine's own drums and notes, for sounds played by hand. Set once there has been a press, since browsers want one before any sound. */
let raw: { drum: AudioEngine["playDrum"]; notes: AudioEngine["playNotes"] } | undefined;
let waking: Promise<void> | undefined; // starting up happens once, however many presses come in meanwhile
async function wake() {
  waking ??= (async () => {
    await engine.init();
    raw = { drum: engine.playDrum.bind(engine), notes: voiced(engine, engine.playNotes.bind(engine), () => p.voice) };
    step = player(engine);
    engine.broke = b => breaks.push(b);
    setRoom(engine, p);
    engine.setMasterVolume(p.masterVolume);
  })();
  await waking;
  await engine.resume();
}
function tick() {
  const len = stepSeconds(p);
  while (grid < engine.currentTime - len * 2) {
    next++;
    grid += len;
    beats.push([next, grid]);
  }
  for (;;) {
    if (grid + swingFraction(p, next) * len >= engine.currentTime + 0.13) break;
    if (queued !== null && next % BAR === 0) turnTo();
    step(p, next, grid + swingFraction(p, next) * len);
    next++;
    grid += len;
    beats.push([next, grid]);
    if (beats.length > 16) beats.shift();
  }
  land();
}
async function start() {
  await wake();
  setRoom(engine, p);
  next = 0;
  begun = grid = engine.currentTime + 0.1;
  on = true;
  flowing = false;
  beats = [[0, grid]];
  clearInterval(timer);
  tick();
  timer = setInterval(tick, 25);
  shown();
  setTimeout(ahead, 300);
}
function stop() {
  on = false;
  clearInterval(timer);
  land(true);
  rec = false;
  down.clear();
  if (queued !== null) {
    const i = queued;
    queued = null;
    bringOut(i);
  }
  ALL.forEach(k => {
    if (turnShown[k]) seen[k]!.has(0) ? show(k, 0) : soon([k]);
  });
  shown();
  refresh();
}
const toggle = () => (on ? stop() : start());
async function record() {
  rec = !rec;
  if (rec && !on) await start();
  shown();
  say(rec ? "Recording. Tap the drum pads or play the notes in time, and they stay where you play them." : undefined);
}
function shown() {
  $("play").setAttribute("aria-label", on ? "Stop" : "Play");
  pressed($("rec"), rec);
  dirty = true;
}
/** How far into the pattern the ear is, in steps. */
let beats: [step: number, time: number][] = []; // when the latest steps were set to play, which keeps the place true through a change of tempo or scene
function heardAt() {
  const t = engine.currentTime - ((engine.ctx as AudioContext | null)?.outputLatency || 0);
  let i = beats.length - 1;
  while (i > 0 && beats[i]![1] > t) i--;
  const a = beats[i],
    b = beats[i + 1];
  return a ? a[0] + (t - a[1]) / (b ? (b[1] - a[1]) / (b[0] - a[0]) : stepSeconds(p)) : -1;
}
/** Put a tap on the nearest step. If that step hasn't played yet it waits until it has, so the tap isn't heard twice. */
function tap(k: number, m?: number, id?: string) {
  const now = heardAt(),
    lo = Math.floor(now),
    off = (n: number) => Math.abs(now - n - swingFraction(p, Math.max(0, n)));
  const w = { k, m, n: Math.max(0, off(lo) <= off(lo + 1) ? lo : lo + 1) };
  waiting.push(w);
  if (id) taking.set(id, w);
  land();
}
/** A note played while recording is held for as long as its key was. */
const taking = new Map<string, Tap>();
function letGo(id: string) {
  const w = taking.get(id);
  if (!w) return;
  taking.delete(id);
  const n = Math.min(size(MELODY) - 1, Math.round(heardAt() - w.n));
  if (n < 2) return;
  w.hold = n;
  if (!waiting.includes(w)) {
    stretch(at(w.n, MELODY), n);
    refresh();
    soon([MELODY], 30);
  }
}
function land(everything = false) {
  const now = waiting.filter(w => everything || w.n < next);
  if (!now.length) return;
  waiting = waiting.filter(w => !now.includes(w));
  for (const { k, m, n, hold, byArp } of now)
    if (m !== undefined || !track(k).steps[at(n, k)]!.active) {
      mark(hold ? "arp" : "tap" + n);
      const st = track(k).steps[at(n, k)]!;
      if (k === MELODY && m !== undefined && n === lastTake && st.active && !st.tie && !byArp)
        st.notes = [...new Set([...st.notes, m])].sort((a, b) => a - b);
      else put(at(n, k), k, 0.8, m);
      if (k === MELODY) {
        lastTake = n;
        if (hold && hold > 1) stretch(at(n, k), hold);
        fit();
      }
      if (k === sel) pick = at(n);
      soon([k], 30);
    }
  refresh();
}
/** Between steps nothing sets the moods, so a sound heard on its own puts on those of its step first. */
const dress = (k: number, i?: number) => {
  const step = on ? Math.max(0, Math.floor(heardAt())) : i,
    now = step === undefined ? moodsAnywhere(p, k) : moodsOn(p, step, k),
    way = isOwn(p, k) ? k : -1;
  if (!on) engine.placeMoods(now.surreal, engine.currentTime, way);
  engine.useRing(way, now.surreal, now.wind);
  engine.random = Math.random;
};
async function hearDrum(k: number, level = 0.8, i?: number) {
  await wake();
  dress(k, i);
  raw!.drum(DRUM_VOICES[k]!.voice, level * track(k).volume, false, engine.currentTime + 0.005);
}
async function hearNotes(notes: number[], level = 0.8, steps = 1.5, i?: number) {
  await wake();
  dress(MELODY, i);
  raw!.notes(
    notes.map(m => midiToFreq(m)),
    steps * stepSeconds(p) * 0.9,
    level * p.melodyTrack.volume,
    null,
    engine.currentTime + 0.005,
    p.synthMode,
  );
}
/** Everything on one step together, moods and all. */
async function hearStep(i: number) {
  if (on) return;
  await wake();
  if (on) return;
  const t = engine.currentTime + 0.03;
  step(p, i, t);
  for (const k of [-1, ...ownRings(p)]) engine.placeMoods(moodsOn(p, i + 1, k).surreal, t + stepSeconds(p) - 0.012, k);
}
/** Let a step be heard on its own. While the beat is playing it will come round by itself. */
function hear(i: number) {
  const st = track().steps[i];
  if (on || !st?.active) return;
  if (sel >= MOOD) return hearStep(i);
  if (sel === MELODY) hearNotes(st.notes, st.velocity, held(i), i);
  else hearDrum(sel, st.velocity, i);
}

// ---- drawing ----
let then = 0,
  drawn = 0,
  pulse = 0;
const lit: (number | null)[] = [],
  STILL = matchMedia("(prefers-reduced-motion:reduce)").matches;
/** One step you can press: a flat tile, lighter on the beats, lighter still under the pointer or the playhead. */
function cell(i: number, n: number, R: number, room: number, { now = false, here = false } = {}) {
  tile(c, i, i + 1, R, R + room, n);
  c.fillStyle = tone(now || here ? TONES.over : strong(i, n) ? TONES.strong : TONES.cell);
  c.fill();
}
/** The picked step is underlined, like the open tab. */
function under(i: number, n: number, R: number, long = 1) {
  tile(c, i, i + long, R - 7.5, R - 4, n);
  c.fillStyle = tone(1);
  c.fill();
}
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - then) / 1000);
  then = now;
  const w = Math.round(cv.clientWidth * (glass && !glass.lost() ? 1.25 : Math.min(2.5, devicePixelRatio || 1)));
  if (!w || ALL.some(k => !shapes[k])) return;
  if (cv.width !== w) {
    cv.width = cv.height = w;
    dirty = true;
  }
  if (repaint(1 - Math.exp(-dt * 5))) dirty = true;
  if (!dirty && !on) {
    if (STILL || now - drawn < 32) return;
    c.setTransform(w / 1000, 0, 0, w / 1000, w / 2, w / 2);
    body(now, Math.min(0.1, (now - drawn) / 1000), null, true);
    printed(Math.min(0.1, (now - drawn) / 1000), -1);
    drawn = now;
    return;
  }
  const since = Math.min(0.1, (now - drawn) / 1000);
  drawn = now;
  const e = 1 - Math.exp(-dt * 20);
  let far = 0;
  const ease = (a: number, b: number) => {
    const d = b - a;
    far = Math.max(far, Math.abs(d));
    return a + d * e;
  };
  place = place.map(([r, h], k) => [ease(r, aim[k]![0]), ease(h, aim[k]![1])] as const);
  turn = turn.map(v => ease(v * 500, 0) / 500);
  for (const L of shapes)
    for (let i = 0; i < POINTS; i++) {
      const d = L.to[i]! - L.h[i]!;
      if (d) {
        L.h[i]! += d * e;
        if (Math.abs(d) > 0.004) far = 1;
      }
    }
  dirty = far > 0.15;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, w, w);
  c.setTransform(w / 1000, 0, 0, w / 1000, w / 2, w / 2);
  const ear = on ? heardAt() : 0,
    beat = on && (ear > 0 || flowing),
    headOf = (n: number) => (beat ? ((ear % n) + n) % n : -1); // each ring goes round at its own length
  if (on)
    for (const k of ALL) {
      const t = turnNow(k);
      if (t !== turnShown[k] && seen[k]!.has(t)) show(k, t);
    }
  if (place[MOOD]![1] > 6) shade();
  let sum = 0;
  for (const k of ALL) {
    const n = size(k),
      head = headOf(n),
      tip = Math.floor((head / n) * POINTS),
      [R, room] = place[k]!,
      open = k === sel,
      edge = open ? R + room + 8 : k === MELODY ? R + room - 9 : R,
      tall = open ? SWELL : k === MELODY ? 9 : room,
      off = track(k).muted,
      hue = tint(k);
    swell(c, shapes[k]!.h, edge, tall, warp[k]!.drift, turn[k]!, {
      fill: css(blend(BG, hue, off ? 0.1 : open ? 0.34 : 0.27)),
      line: off ? 0.05 : open ? 0 : 0.1,
    });
    if (beat && !off) sum += clamp(shapes[k]!.h[wrapPoint(tip)]!);
    if (beat && !off) {
      const tail = Math.round((POINTS / n) * 0.9),
        N = 12;
      for (let q = 0; q < N; q++) {
        const a = tip - Math.round((tail * (N - q)) / N),
          z = tip - Math.round((tail * (N - 1 - q)) / N);
        if (shapes[k]!.h[wrapPoint(z)]! > 0.05)
          swell(c, shapes[k]!.h, edge, tall, warp[k]!.drift, turn[k]!, {
            from: a,
            to: z,
            fill: css(blend(blend(BG, hue, open ? 0.34 : 0.27), blend(hue, FLARE, 0.5), (q + 1) / N)),
          });
      }
    }
    if (k === MELODY) notes(R, open ? room : room - 14, open, off ? -1 : head, off);
    else hits(k, R, room, open, off ? -1 : head, off);
    const step = off ? -1 : Math.floor(head);
    if (step >= 0 && step !== struck[k]) {
      const s = track(k).steps[step]!;
      if (s.active && !s.tie) {
        push(k, (step + 0.5) / n, s.velocity * track(k).volume);
        sendOut(k, step);
      }
    }
    struck[k] = step;
    light(k, step);
  }
  p.moodRings.forEach((m, j) => light(MOOD + j, m.placed ? Math.floor(headOf(m.steps.length)) : -1));
  if (queued !== null)
    ($("scenes").children[queued]!.lastElementChild as HTMLElement).style.transform = `scaleX(${clamp((((ear % BAR) + BAR) % BAR) / BAR)})`;
  if (place[MOOD]![1] > 6) acts(...place[MOOD]!, headOf(size(MOOD + (sel >= MOOD ? sel - MOOD : shownMood))));
  p.moodRings.forEach((m, j) => {
    const n = m.steps.length,
      spin = turn[MOOD + j]! * n;
    if (m.placed)
      m.steps.forEach((s, i) => {
        if (s.active) {
          piece(c, i + spin + 0.05, i + spin + 0.95, HUB + 2 + j * 4.6, HUB + 4.6 + j * 4.6, n);
          c.fillStyle = css(blend(BG, tint(MOOD + j), sel === MOOD + j ? 1 : 0.6));
          c.fill();
        }
      });
  });
  if (Math.abs(sum - pulse) > 0.01) dirty = true;
  pulse += (sum - pulse) * (1 - Math.exp(-dt * (sum > pulse ? 40 : 9)));
  glow();
  body(now, since, beat ? ear : null);
  callOut();
  printed(since, beat ? ear : -1);
}
// ---- onto the glass ----
const glass = printer($<HTMLCanvasElement>("glass"), cv);
let breaks: Break[] = []; // what the moods have broken, until it's heard
let glazed = false; // the clean picture shows until the first print
let calm = 0; // the picture holds still while the pointer is on it
/** How long each drum's mark on the trail is, in seconds. */
const LASTS = [0.2, 0.13, 0.035, 0.09, 0.17, 0.05, 0.22, 0.07];
/** Lay the glass over the whole window, or on a phone over the circle and a little below. */
function fitGlass() {
  if (!glass) return;
  const root = document.documentElement,
    b = cv.getBoundingClientRect(),
    side = document.querySelector("aside")!.getBoundingClientRect(),
    narrow = innerWidth <= 900,
    x = b.left + scrollX,
    y = narrow ? b.top + scrollY : b.top,
    tall = narrow ? y + b.height + 60 : innerHeight,
    { style } = $("glass");
  style.left = `${-x}px`;
  style.top = `${-y}px`;
  style.width = `${root.clientWidth}px`;
  style.height = `${tall}px`;
  glass.fit(root.clientWidth, tall, x + b.width / 2, y + b.height / 2, b.width, narrow ? 1e6 : side.left - 14, b.width < 520 ? 1 : 1.5);
}
/** Print the picture as it is now. `ear` is where in the loop we are, or below 0 if it isn't playing. */
function printed(dt: number, ear: number) {
  if (!glass) return;
  if (glass.lost()) return void document.documentElement.classList.remove("glass");
  const held = drag || (over && over.i >= 0);
  calm += ((held ? 1 : 0) - calm) * (1 - Math.exp(-dt * 12));
  const here = ear < 0 ? null : moodsOn(p, Math.floor(ear));
  const heard = engine.isReady ? engine.currentTime - ((engine.ctx as AudioContext | null)?.outputLatency || 0) : 0;
  for (const b of breaks) if (b.time <= heard && heard - b.time < 0.3 && on) scarOf(b);
  breaks = on ? breaks.filter(b => b.time > heard) : [];
  if (!glazed) document.documentElement.classList.add("glass");
  glazed = true;
  glass.draw(dt, {
    moods: here ? MOOD_KEYS.map(m => here.surreal[m]) : pulls(),
    wind: here?.wind ?? 0,
    calm,
    screen: printOf(),
    still: STILL,
  });
}
/** The open ring's name, in the corner by the circle, with a line to where the ring is. What the moods do to the ring happens to the name. */
let called = "";
function callOut() {
  const el = $("call"),
    name = label(sel),
    [R, room] = place[slot()]!,
    r = R + room + (sel < MOOD ? 4 : 0),
    key = [name, r.toFixed(1), cv.clientWidth].join();
  if (key === called) return;
  if (!called.startsWith(name + ",")) misname();
  called = key;
  const x = -479 + ((name.length * parseFloat(getComputedStyle(el).fontSize) * 0.6) / cv.clientWidth) * 1000,
    y = -434,
    far = Math.hypot(x, y),
    [a, b] = [(x / far) * r, (y / far) * r];
  $("lead").setAttribute("d", `M-479 ${y}H${x.toFixed(1)}L${a.toFixed(1)} ${b.toFixed(1)}`);
  $("leadEnd").setAttribute("d", `M${(a - 5).toFixed(1)} ${(b - 5).toFixed(1)}h10v10h-10z`);
}
let misnamed = 0;
/** Say the name the way the ring was just played, for as long as that step lasts. Without a break, say it plainly. */
function misname(b?: Break) {
  const el = $("call"),
    name = label(sel);
  clearTimeout(misnamed);
  el.style.translate = "";
  el.textContent = name;
  if (!b || STILL) return;
  if (b.kind === "stutter") el.textContent = name.slice(0, 2).repeat(b.amount - 1) + name;
  else if (b.kind === "drop") el.textContent = "-".repeat(name.length);
  else if (b.kind === "swap") el.textContent = label(b.amount);
  else if (b.kind === "limb") el.textContent = name + name.at(-1);
  else el.style.translate = b.kind === "leap" ? `0 ${b.amount > 0 ? -7 : 7}px` : "-10px";
  misnamed = setTimeout(misname, Math.max(140, stepSeconds(p) * 1000));
}
/** Everything in the column is printed in the preset's dots too. */
const printOf = () => (p.print < 0 ? screenOf(preset) : p.print);
let grained = -1;
function grain() {
  const now = printOf();
  if (now === grained) return;
  grained = now;
  document.documentElement.style.setProperty("--grain", `url(${dotted(now)}) 0 0/90px 90px`);
}
/** Where a ring is on the circle, from its inside to the top of its shape. */
const bandOf = (k: number) => [place[k]![0] - 3, place[k]![0] + place[k]![1] + (k === sel || k === MELODY ? SWELL + 8 : 5)] as const;
function scarOf(b: Break) {
  const n = size(b.ring),
    [inner, outer] = bandOf(b.ring),
    to =
      b.kind === "swap"
        ? place[b.amount]![0] - place[b.ring]![0]
        : b.kind === "leap"
          ? Math.sign(b.amount) * Math.min(place[MELODY]![1] * 0.4, Math.abs(b.amount) * 9)
          : 0;
  if (b.ring === sel) misname(b);
  if (!STILL)
    $("r" + b.ring).parentElement!.animate(
      [{ transform: "translateX(-5px) skewX(-7deg)" }, { transform: "translateX(3px)" }, { transform: "none" }],
      { duration: 130, easing: "steps(2)" },
    );
  glass!.scar(b, (b.count % n) / n, 1 / n, inner, outer, to, stepSeconds(p) * (b.ring === sel ? 2.4 : 1.6));
}
/** What a step sends out across the page: a drum in its own colour, a note in its pitch's. */
function sendOut(k: number, i: number) {
  if (!glass || STILL) return;
  const n = size(k),
    s = track(k).steps[i]!,
    loud = s.velocity * track(k).volume,
    cuts = breaks.find(b => b.ring === k && b.kind === "stutter" && b.count % n === i)?.amount ?? 1;
  if (k !== MELODY) return glass.sound(i / n, 0.86 / n, tint(k), loud, cuts > 1 ? stepSeconds(p) * 0.95 : LASTS[k]!, cuts);
  s.notes.forEach((m, j) =>
    glass.sound((i + j / s.notes.length) / n, 0.9 / n / s.notes.length, pitchTint(m, p.rootNote), loud, held(i) * stepSeconds(p) * 0.8, cuts),
  );
}
new ResizeObserver(fitGlass).observe($("disc"));
addEventListener("resize", fitGlass);
const struck: number[] = []; // the step each ring last pushed the body on
/** The body goes on moving when nothing else does. Between full pictures only the middle is drawn again. */
function body(now: number, dt: number, ear: number | null, alone = false) {
  const m = pulls();
  live(m, now / 1000, dt, ear === null ? 0 : moodsOn(p, Math.floor(ear)).wind, STILL);
  c.save();
  if (alone) {
    c.beginPath();
    c.arc(0, 0, HUB, 0, TAU);
    c.clip();
    c.clearRect(-HUB, -HUB, HUB * 2, HUB * 2);
  }
  const grabbed = grab ? grab.mood : over?.i === -1 ? (over.row ?? null) : null;
  drawBody(c, m, { on, grabbed, loud: STILL ? 0 : clamp(pulse / 4) });
  if (grabbed === null) tag("mood");
  else tag("mood", `${MOOD_NAMES[grabbed]} ${Math.round(m[grabbed]! * 100)}`, nameAt(grabbed));
  c.restore();
}
/** A word on the circle, for what the pointer is on. It's part of the page and not the picture, so it's never broken up. */
function tag(kind: "note" | "mood", text = "", [x, y]: readonly [number, number] = [0, 0]) {
  const el = $(kind + "Tag"),
    px = (v: number, most: number) => `calc(${((clamp(v, -most, most) / 1000) * cv.clientWidth).toFixed(1)}px - 50%)`;
  if (el.textContent !== text) el.textContent = text;
  if (text) el.style.translate = `${px(x, 455)} ${px(y, 480)}`;
}
/** The page's own colour, on its way to where the preset and the moods want it. */
let page: Colour = pageTint("", [0, 0, 0, 0, 0]);
function repaint(e: number) {
  const to = pageTint(preset, moods());
  if (page.every((v, i) => Math.abs(v - to[i]!) < 0.3) && painted) return false;
  page = painted ? page.map((v, i) => v + (to[i]! - v) * e) : to;
  painted = true;
  setPage(page.map(Math.round));
  const { style } = document.documentElement;
  for (const [name, t] of [
    ["bg", 0],
    ["t1", TONES.cell],
    ["t2", 0.12],
    ["t3", 0.27],
    ["line", 0.2],
  ] as const)
    style.setProperty("--" + name, tone(t));
  return true;
}
let painted = false;
// ---- rings laid flat, for the pads, the moods and the scenes ----
/** A mark on a strip: which step, how many steps long, and its top and height in a space 12 high. */
type Mark = [step: number, length: number, top: number, height: number];
const laid = new Map<SVGSVGElement, string>(); // what each strip shows now
/** Draw marks of [step, how many steps, top, height] over a line as long as the ring, in a space 12 high. */
function lay(svg: SVGSVGElement, n: number, marks: Mark[], base = "") {
  const key = n + base + marks.join(";");
  if (laid.get(svg) === key) return false;
  laid.set(svg, key);
  svg.innerHTML =
    `<rect class="base" x="0" y="11" width="${n * 10 - 3}" height="1"/>${base}` +
    marks.map(([i, len, y, h]) => `<rect x="${i * 10}" y="${y.toFixed(1)}" width="${len * 10 - 3}" height="${h.toFixed(1)}"/>`).join("");
  return true;
}
const flat: [Mark, Element][][] = Array.from({ length: 14 }, () => []); // the marks on each strip, for lighting them as they play
function layRing(k: number) {
  const t = track(k),
    s = t.steps,
    n = s.length,
    svg = $("r" + k).querySelector("svg")!,
    bar = (i: number, v: number): Mark => {
      const h = 2 + 9 * clamp(v) ** 0.7;
      return [i, 1, 11 - h, h];
    };
  let marks: Mark[];
  if (k === MELODY) {
    const all = s.flatMap(x => (x.active ? x.notes : [])),
      lo = Math.min(...all),
      wide = Math.max(7, Math.max(...all) - lo);
    marks = s.flatMap((x, i) => (x.active && !x.tie ? x.notes.map((m): Mark => [i, Math.min(held(i), n - i), 8 - ((m - lo) / wide) * 8, 2]) : []));
  } else marks = k >= MOOD && !t.placed ? [] : s.flatMap((x, i) => (x.active ? [bar(i, x.velocity * (k < MOOD ? t.volume : 1))] : []));
  if (lay(svg, n, marks, k >= MOOD && !t.placed ? `<rect class="dim" x="0" y="8" width="${n * 10 - 3}" height="3"/>` : "")) {
    flat[k] = marks.map((m, j) => [m, svg.children[j + 1]!]);
    lit[k] = null;
  }
}
/** A whole scene at a glance: how much is hit on each step of its first bar. */
function layScene(j: number) {
  const q = j === cur ? p : scenes[j]?.p,
    svg = $("scenes").children[j]!.querySelector("svg")!;
  if (!q) {
    laid.delete(svg);
    return void svg.replaceChildren();
  }
  lay(
    svg,
    BAR,
    Array.from({ length: BAR }, (_, i): Mark => {
      let v = 0;
      for (const t of [...q.drumTracks, q.melodyTrack]) {
        const x = t.steps[i % t.steps.length]!;
        if (x.active && !t.muted) v += x.velocity * t.volume;
      }
      const h = clamp(v / 3) * 11;
      return [i, 1, 11 - h, h];
    }).filter(m => m[3]),
  );
}
/** Light the marks on this step. */
function light(k: number, now: number) {
  if (lit[k] === now) return;
  lit[k] = now;
  for (const [[i, len], el] of flat[k]!) el.classList.toggle("now", now >= i && now < i + len);
}
/** A step flares as it plays and cools over the next one. */
const strong = (i: number, n: number) => (n % 4 ? !i : !(i % 4)); // where the beats fall, if this many steps has beats
const warmth = (head: number, i: number, len: number, n: number) => {
  if (head < 0) return 0;
  const q = (((head - i) % n) + n) % n;
  return q < len ? 1 : clamp(1 - (q - len) * 1.6);
};
function hits(k: number, R: number, room: number, open: boolean, head: number, off: boolean) {
  const s = track(k).steps,
    n = s.length,
    spin = turn[k]! * n;
  if (open) for (let i = 0; i < n; i++) cell(i, n, R, room, { now: Math.floor(head) === i, here: over?.i === i });
  s.forEach((st, i) => {
    if (!st.active) return;
    const col = css(blend(blend(BG, tint(k), off ? (open ? 0.35 : 0.2) : open ? 1 : TONES.quiet), FLARE, warmth(head, i, 1, n) * (open ? 0.72 : 1))),
      loud = st.velocity * track(k).volume;
    if (open) {
      tile(c, i + spin, i + spin + 1, R, R + room * (0.1 + 0.9 * loud), n);
    } else piece(c, i + spin + 0.04, i + spin + 0.6, R - 1, R + 2 + (room - 3) * loud, n);
    c.fillStyle = col;
    c.fill();
  });
  if (open && pick !== null) under(pick, n, R);
}
/** The open mood. All the way round it is one unbroken band. Once placed it has steps like a drum, and shades what it touches. */
let shownMood = 0;
function acts(R: number, room: number, head: number) {
  if (sel >= MOOD) shownMood = sel - MOOD;
  const m = p.moodRings[shownMood]!,
    k = MOOD + shownMood,
    n = m.steps.length,
    spin = turn[k]! * n,
    most = p.surreal[MOOD_KEYS[shownMood]!];
  for (let i = 0; i < n; i++) cell(i, n, R, room, { now: Math.floor(head) === i, here: over?.i === i });
  if (!m.placed) {
    for (let i = 0; i < n; i++) {
      tile(c, i, i + 1, R, R + room * Math.max(0.03, most), n);
      c.fillStyle = css(blend(BG, tint(k), Math.floor(head) === i ? 0.62 : 0.45));
      c.fill();
    }
    return;
  }
  m.steps.forEach((s, i) => {
    if (!s.active) return;
    const a = i + spin,
      wind = shownMood === 3 ? 0.4 + 0.6 * (moodsOn(p, i).wind ?? 1) : 1,
      top = R + room * (0.1 + 0.9 * s.velocity);
    tile(c, a, a + 1, R, top, n);
    c.fillStyle = css(blend(blend(BG, tint(k), wind), FLARE, warmth(head, i, 1, n) * 0.72));
    c.fill();
    if (shownMood === 2) {
      const q = xy(R + room / 2 + 3, (a + 0.5) / n),
        t = GLITCHES[s.glitch]!;
      c.font = `500 ${t.length > 5 ? 28 : 38}px 'IBM Plex Mono',monospace`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillStyle = css(INK);
      c.fillText(t, ...q);
      c.save();
      tile(c, a, a + 1, R, top, n);
      c.clip();
      c.fillStyle = css(BG);
      c.fillText(t, ...q);
      c.restore();
    } // dark on the filled part, light past it
  });
  if (pick !== null && sel >= MOOD) under(pick, n, R);
}
/** Behind the rings, the slices of the loop that the open mood touches. Rings of another length drift past it, so there's no one place to shade on those. */
function shade() {
  if (sel >= MOOD) shownMood = sel - MOOD;
  const m = p.moodRings[shownMood]!,
    n = m.steps.length,
    spin = turn[MOOD + shownMood]! * n,
    even = ALL.every(q => size(q) === n),
    R = place[MOOD]![0];
  if (!m.placed) return;
  c.fillStyle = css(blend(BG, tint(MOOD + shownMood), 0.13));
  m.steps.forEach((s, i) => {
    if (!s.active) return;
    const a = i + spin;
    if (even) {
      tile(c, a, a + 1, INSIDE, R - 5, n);
      c.fill();
    } else
      for (const q of ALL)
        if (size(q) === n) {
          tile(c, a, a + 1, place[q]![0] - 4, place[q]![0] + place[q]![1] + 4, n);
          c.fill();
        }
  });
}
function notes(R: number, room: number, open: boolean, head: number, off: boolean) {
  const s = p.melodyTrack.steps,
    N = rows.length,
    tall = room / N,
    y = (m: number) => R + (rowOf(rows, m) + 0.5) * tall,
    n = s.length,
    spin = turn[MELODY]! * n,
    thick = open ? Math.max(8, tall * 0.84) : 4;
  if (open) {
    for (let i = 0; i < n; i++) {
      const here = over?.i === i || (pick !== null && owner(pick) === owner(i) && s[owner(i)]!.active && at(i - owner(i)) < held(owner(i)));
      const now = Math.floor(head) === i,
        lift = now || here ? 0.07 : strong(i, n) ? 0.03 : 0;
      tile(c, i, i + 1, R, R + room, n, 1.6);
      c.fillStyle = tone(0.05 + lift);
      c.fill();
      rows.forEach((m, j) => {
        if ((m - p.rootNote) % 12) return;
        tile(c, i, i + 1, R + j * tall, R + (j + 1) * tall, n, 1.6);
        c.fillStyle = tone(0.115 + lift);
        c.fill();
      });
    } // the root, once an octave, is lighter
    for (let j = 1; j < N; j++) {
      c.beginPath();
      c.arc(0, 0, R + j * tall, 0, TAU);
      c.strokeStyle = css(BG, 0.45);
      c.lineWidth = 1.4;
      c.stroke();
    }
    for (const q of sounds[MELODY]!.notes)
      for (const hz of q.hz) {
        const r = y(freqToMidi(hz));
        piece(c, q.at * n + spin, (q.at + q.length) * n + spin, r - thick * 0.28, r + thick * 0.28, n);
        c.fillStyle = css(blend(BG, pitchTint(freqToMidi(hz), p.rootNote), 0.36));
        c.fill();
      } // what the moods really play
    if (over && over.i >= 0 && !drag) {
      const m = rows[over.row!]!;
      if (!noteAt(over).note) {
        const r = y(m);
        tile(c, over.i, over.i + 1, r - thick / 2, r + thick / 2, n, 3);
        c.fillStyle = css(blend(BG, pitchTint(m, p.rootNote), 0.5));
        c.fill();
      }
    }
  }
  s.forEach((st, i) => {
    if (!st.active || st.tie) return;
    for (const m of st.notes) {
      const r = y(m);
      tile(c, i + spin, i + spin + held(i), r - thick / 2, r + thick / 2, n, open ? 3 : 1.6);
      c.fillStyle = css(
        blend(
          blend(BG, pitchTint(m, p.rootNote), off ? (open ? 0.35 : 0.2) : open ? 1 : TONES.quiet),
          FLARE,
          warmth(head, i, held(i), n) * (open ? 0.8 : 1),
        ),
      );
      c.fill();
    }
  });
  if (head >= 0)
    for (const a of played) {
      const now = heardAt(),
        from = a.n,
        to = Math.min(a.n + a.long, now);
      if (to <= from || now - a.n > n * 0.5) continue;
      const r = y(a.m);
      piece(c, (from % n) + 0.02, (from % n) + (to - from) - 0.02, r - thick * 0.5, r + thick * 0.5, n);
      c.fillStyle = css(blend(pitchTint(a.m, p.rootNote), FLARE, 0.6), clamp(1 - (now - to) / 3) * 0.9);
      c.fill();
    } // what you're playing by hand
  if (!open) return tag("note");
  if (pick !== null) {
    const o = owner(pick);
    under(o, n, R, s[o]!.active ? held(o) : 1);
  }
  const pointed = over && over.i >= 0 ? over : null; // the pointer, if it's on a step
  const i = drag?.i ?? pointed?.i ?? pick;
  const st = i === null ? undefined : s[owner(i)];
  const m = drag ? drag.m : pointed ? (noteAt(pointed).note ?? rows[pointed.row!]) : st?.active ? st.notes[0] : undefined;
  if (i !== null && m !== undefined) {
    tag("note", noteName(m), xy(R + room + 20, (i + 0.5) / n));
  } else tag("note");
}

// ---- choosing a ring ----
function choose(k: number) {
  if (k !== sel) {
    pick = null;
    over = null;
  }
  sel = k;
  if (k < MOOD) who = k;
  if (k > MELODY || (k < MELODY && (open === "mel" || open === "arp"))) tab("fx");
  else if (k === MELODY) tab(tune);
  aim = places(k);
  say();
}
/** The folders under the ring: the sliders, playing the melody, its voice, and the loop as a whole. One is open at a time, or none. */
type Tab = "fx" | "arp" | "mel" | "set" | "";
const FOLDERS = [
  ["fx", "Fx"],
  ["arp", "Arp"],
  ["mel", "Mel"],
  ["set", "Set"],
] as const;
let open: Tab = "fx";
let tune: "arp" | "mel" = "arp"; // the melody's folder that was open last
function tab(to: Tab) {
  open = to;
  if (to === "arp" || to === "mel") tune = to;
  for (const [t, id] of FOLDERS) {
    $("p" + id).hidden = t !== to;
    $("t" + id).setAttribute("aria-expanded", String(t === to));
  }
  fitGlass();
}
/** Which folders there are, and what each says about itself while it's shut. */
function sayFolders() {
  const mine = sel === MELODY;
  $("tArp").hidden = !mine && !down.size && open !== "arp";
  $("tMel").hidden = !mine;
  $("sFx").innerHTML = MOOD_KEYS.map((_, q) => `<i style="--c:${css(tint(MOOD + q))};--v:${knob(q).toFixed(2)}"></i>`).join("");
  $("sArp").textContent = arp.order === "Off" ? "Arp off" : `${arp.order} ${RATES[arp.rate]![0]}${arp.latch ? ", latched" : ""}`;
  $("sMel").textContent = MODES.find(([m]) => m === p.synthMode)![1];
  $("sSet").textContent = `${p.tempo} bpm, ${NOTE_NAMES[p.rootNote % 12]} ${SCALE_NAMES[p.scale]!.toLowerCase()}`;
}
// ---- muting ----
const mutes = () => ALL.map(k => !!track(k).muted);
function setMutes(list: boolean[]) {
  list.forEach((v, k) => {
    track(k).muted = v;
  });
  if (p.moodRings[2]!.placed) soon(ALL);
  refresh();
}
function mute(k: number) {
  solo = null;
  setMutes(mutes().map((v, q) => (q === k ? !v : v)));
  say(`${label(k)} ${track(k).muted ? "muted" : "back on"}. Hold sounds to hear it alone.`);
}
/** Hear one ring alone. The same again brings everything back as it was. */
function hearOnly(k: number) {
  if (solo?.k === k) {
    const { was } = solo;
    solo = null;
    setMutes(was);
    return say("Everything back as it was.");
  }
  if (!solo && ALL.every(q => mutes()[q] === (q !== k))) {
    setMutes(ALL.map(() => false));
    return say("Everything back on.");
  }
  const was = solo?.was ?? mutes();
  setMutes(ALL.map(q => q !== k));
  solo = { k, was };
  say(`Only ${label(k)}. Hold its sounds again to bring the rest back.`);
}
// ---- the arp ----
const played: { m: number; n: number; t: number; long: number; until: number }[] = [];
let arpTimer = 0;
let arpFrom = 0; // when it began, if the beat isn't running
let arpWay: string | null = null; // what its timing was worked out from
let arpNext = 0;
let arpCount = 0;
/** The notes the arp runs through: what you hold, stacked into chords and carried up the octaves. */
function arpNotes() {
  const held = [...new Set(down.values())];
  if (arp.order !== "Played") held.sort((a, b) => a - b);
  const stack = held.flatMap(m =>
      Array.from({ length: arp.chord }, (_, j) => {
        let q = m;
        for (let n = 0; n < j * 2; n++) q = scaleStep(1)(q);
        return q;
      }),
    ),
    up = Array.from({ length: arp.octaves }, (_, o) => stack.map(m => m + o * 12)).flat();
  if (arp.order === "Played") return up;
  const sorted = [...new Set(up)].sort((a, b) => a - b);
  return arp.order === "Down" ? sorted.reverse() : arp.order === "Both" ? [...sorted, ...sorted.slice(1, -1).reverse()] : sorted;
}
/** While notes are held, play them in time: on the beat if it's running, by itself if not. */
function arpTick() {
  if (!down.size || arp.order === "Off") {
    clearInterval(arpTimer);
    arpTimer = 0;
    return refresh();
  }
  const len = stepSeconds(p),
    rate = RATES[arp.rate]![1],
    now = engine.currentTime,
    from = on ? begun : arpFrom,
    way = `${from}/${rate}`;
  if (way !== arpWay) {
    arpWay = way;
    arpNext = Math.max(0, Math.ceil((now + 0.004 - from) / (rate * len) - 0.001));
  }
  for (;;) {
    const n = arpNext * rate,
      late = on && rate === 1 ? swingFraction(p, arpNext) : 0,
      t = from + (n + late) * len;
    if (t >= now + 0.1) break;
    arpNext++;
    if (t < now - 0.02) continue;
    const list = arpNotes(),
      last = played.at(-1)?.m,
      m =
        arp.order === "Random"
          ? (() => {
              const q = list.length > 1 ? list.filter(x => x !== last) : list;
              return q[Math.floor(Math.random() * q.length)]!;
            })()
          : list[arpCount % list.length]!,
      long = rate * arp.length;
    arpCount++;
    dress(MELODY);
    raw!.notes([midiToFreq(m)], long * len, 0.8 * p.melodyTrack.volume, null, t, p.synthMode);
    played.push({ m, n, t, long, until: t + long * len });
    if (played.length > 24) played.shift();
    if (rec && on) {
      const at16 = Math.round(n);
      if (!waiting.some(w => w.k === MELODY && w.n === at16) && lastArp !== at16) {
        waiting.push({ k: MELODY, m, n: at16, byArp: true, hold: Math.max(1, Math.min(Math.round(rate), Math.round(long))) });
        lastArp = at16;
      }
    }
  }
  if (on) land();
}
let lastArp = -1,
  lastTake = -1;
/** A note key goes down. Without the arp it plays its note. With it, the arp runs for as long as anything is held, or latched. */
async function press(id: string, i: number): Promise<void> {
  if (arp.order === "Off") return key(i, id);
  const m = scaleUp(i);
  const fresh = !down.size;
  if (sel !== MELODY) choose(MELODY);
  if (arp.latch) {
    if (!down.delete("L" + m)) down.set("L" + m, m);
  } else down.set(id, m);
  refresh();
  if (!down.size) return;
  await wake();
  if (fresh) {
    arpFrom = engine.currentTime + 0.02;
    arpWay = null;
    arpCount = 0;
    lastArp = -1;
  }
  if (!arpTimer) {
    arpTimer = setInterval(arpTick, 25);
    arpTick();
  }
}
function release(id: string) {
  letGo(id);
  if (down.delete(id)) refresh();
}
function setArp(what: Partial<Arp>) {
  const latch = arp.latch,
    off = arp.order === "Off";
  Object.assign(arp, what);
  if (arp.order === "Off" || (latch && !arp.latch)) down.clear();
  if (off && arp.order !== "Off")
    say(TOUCH ? "Hold a note and the arp plays it in time. Latch keeps it going." : "Hold notes with A to K, or click one. Latch keeps them going.");
  refresh();
}
/** Light the key whose note the arp is playing. */
const lamp: boolean[] = [];
function glow() {
  const now = engine.isReady ? engine.currentTime : 0,
    a = arpTimer ? played.findLast(x => x.t <= now && now < x.until + 0.03) : undefined;
  for (let j = 0; j < 8; j++) {
    const v = !!a && (a.m - keyed[j]!) % 12 === 0;
    if (lamp[j] !== v) {
      lamp[j] = v;
      $("keys").children[j]!.classList.toggle("hot", v);
    }
  }
}
/** A pad picks its ring. It also sounds, except when it would only be switching rings over a playing beat. */
function pad(k: number) {
  const same = k === sel;
  choose(k);
  if (k === MELODY) {
    const st = track().steps.find(s => s.active && !s.tie);
    if (!on && st) hearNotes(st.notes, st.velocity);
    return;
  }
  if (rec && on) tap(k);
  if (!on || same || rec) hearDrum(k);
}
/** A note key plays its note, and with Record on it stays where it was played. */
function key(i: number, id?: string) {
  const m = scaleUp(i);
  if (sel !== MELODY) choose(MELODY);
  hearNotes([m]);
  if (rec && on) tap(MELODY, m, id);
}
/** The note on key number i: that many steps up the scale from the lowest one. */
function scaleUp(i: number): number {
  let m = base;
  while (!inScale(p, m) || i--) m++;
  return m;
}
function octave(by: number) {
  base = clamp(base + by * 12, 24, 84);
  refresh();
}
/** Bring every label up to date with the pattern. */
function refresh() {
  const mel = sel === MELODY,
    s = track().steps,
    i = pick === null ? null : owner(pick),
    st = i !== null && s[i]!.active ? s[i]! : null,
    set = (id: string, t: string | number) => {
      $(id).textContent = String(t);
    },
    tell = (id: string, t: string, v: string | number = "") => {
      $(id).innerHTML = v === "" ? t : `${t} <em>${v}</em>`;
    };
  keyed = [0, 1, 2, 3, 4, 5, 6, 7].map(scaleUp);
  all("button", $("keys")).forEach((b, j) => pressed(b, arp.order !== "Off" && [...down.values()].includes(keyed[j]!)));
  all("button", $("orders")).forEach(b => pressed(b, b.dataset.o === arp.order));
  pressed($("latch"), arp.latch);
  btn("latch").disabled = arp.order === "Off";
  for (const f of ["rate", "octaves", "chord"] as const) select(f).value = String(arp[f]);
  input("length").value = String(arp.length * 100);
  for (const q of ALL) {
    const b = $("q" + q),
      off = !!track(q).muted;
    pressed(b, off);
    b.parentElement!.classList.toggle("off", off);
    b.parentElement!.classList.toggle("on", q === sel);
    $("r" + q).querySelector("u")!.hidden = !isOwn(p, q);
  }
  set("what", label(sel));
  set("rollThis", `Randomize ${label(sel)}`);
  all("button", $("prints")).forEach((b, j) => pressed(b, j === printOf()));
  sayFolders();
  grain();
  $("step").hidden = pick === null;
  document.documentElement.style.setProperty("--pick", css(tint(sel)));
  for (let q = 0; q < 14; q++) layRing(q);
  for (let j = 0; j < 4; j++) layScene(j);
  const one = scope === "one",
    name1 = label(who);
  pressed($("sAll"), !one);
  pressed($("sOne"), one);
  set("sOne", name1);
  btn("match").disabled = one ? !isOwn(p, who) : !ownRings(p).length;
  set("match", one ? "Match all" : "Even out");
  for (let q = -1; q < 5; q++) {
    const v = knob(q);
    if (document.activeElement !== $("m" + q)) input("m" + q).value = String(v * 100);
    set("o" + q, Math.round(v * 100));
    $("o" + q).classList.toggle("own", q >= 0 && one && !!p.own[who]?.[q]);
    $("t" + q).innerHTML = (
      q < 0 ? [] : one ? (p.own[who]?.[q] ? [p.surreal[MOOD_KEYS[q]!]] : []) : ALL.filter(k => p.own[k]?.[q]).map(k => amounts(p, k)[MOOD_KEYS[q]!])
    )
      .map(x => `<s style="left:${x * 100}%"></s>`)
      .join("");
  }
  const mood = sel >= MOOD ? sel - MOOD : -1;
  for (let q = 0; q < 14; q++) pressed($("r" + q), q === sel);
  p.moodRings.forEach((r, q) => {
    const n = r.steps.filter(x => x.active).length;
    $("r" + (MOOD + q)).setAttribute("aria-label", `${MOOD_NAMES[q]}, ${!r.placed ? "all the way round" : `on ${n} step${n === 1 ? "" : "s"}`}`);
  });
  $("moodbox").hidden = mood < 0;
  set("flip", mood >= 0 ? `Invert ${label(sel)}` : "");
  set("clear", bare() ? "Reset" : "Clear");
  $("spread").hidden = mood >= 0;
  btn("spread").disabled = bare();
  pressed($("all"), mood >= 0 && !track().placed);
  btn("undo").disabled = !past.length && !shelved.length;
  tell("nSize", "Length", mood >= 0 && !track().placed ? "" : size());
  all("button", $("scenes")).forEach((b, j) => {
    pressed(b, j === cur);
    b.classList.toggle("next", j === queued);
    if (j !== queued) (b.lastElementChild as HTMLElement).style.transform = "";
    b.classList.toggle("bare", j !== cur && !scenes[j]);
    b.setAttribute("aria-label", `Scene ${ABCD[j]}${j === cur ? ", playing now" : scenes[j] ? "" : ", empty"}`);
  });
  for (const [f, v] of [
    ["tempo", p.tempo],
    ["swing", Math.round(p.swing * 100)],
  ] as const) {
    if (document.activeElement !== $(f)) input(f).value = String(v);
    set("o" + f, v);
  }
  select("root").value = String(p.rootNote % 12);
  select("scale").value = p.scale;
  select("preset").value = preset;
  touch();
  if (mood >= 0) tell("nHits", "Steps", track().placed ? s.filter(x => x.active).length : "all");
  else tell("nHits", mel ? "Notes" : "Hits", s.filter(x => x.active && !x.tie).length);
  if (mood >= 0) tell("nLevel", "Amount", Math.round(knob(mood) * 100));
  else if (mel) tell("nLevel", "Shift all");
  else tell("nLevel", "Loud", Math.round(track().volume * 100));
  tell("nStep", "Step", st ? i! + 1 : "–");
  tell("nChord", "Chord", mel && st ? st.notes.length : "");
  $("dChord").hidden = !mel;
  $("dHold").hidden = !mel && mood !== 2;
  all("[data-do=prev],[data-do=next]").forEach(b => {
    b.disabled = bare() || (mood >= 0 && !track().placed);
  });
  if (mel) tell("nOne", "Pitch", st ? noteName(st.notes[0]!) : "");
  else tell("nOne", mood >= 0 ? "Here" : "Loud", st ? Math.round(st.velocity * 100) : "");
  if (mood === 2) tell("nHold", "Glitch", st ? GLITCHES[st.glitch]! : "");
  else tell("nHold", "Hold", mel && st ? held(i!) : "");
  all("[data-one]").forEach(b => {
    b.disabled = !st || (!mel && mood !== 2 && b.dataset.one === "hold") || (!mel && b.dataset.one === "chord");
  });
  all("button", $("keys")).forEach((b, j) => {
    const m = scaleUp(j);
    b.firstElementChild!.textContent = noteName(m);
    b.classList.toggle("root", (m - p.rootNote) % 12 === 0);
  });
  all("button", $("modes")).forEach(b => pressed(b, b.dataset.m === p.synthMode));
  VOICE.forEach((_, j) => {
    if (document.activeElement !== $("v" + j)) input("v" + j).value = String(p.voice[j]! * 100);
  });
  all<HTMLInputElement>("input[type=range]").forEach(b => b.style.setProperty("--v", String((+b.value - +b.min) / (+b.max - +b.min))));
  dirty = true;
}
function say(text?: string): void {
  $("say").textContent =
    text ??
    (sel < MOOD
      ? HELP[sel === MELODY ? 1 : 0]!
      : track().placed
        ? `${PRESS} a step to put ${label(sel)} there, or sweep across several. Drag outward for more.`
        : `${label(sel)} acts all the way round. ${PRESS} a step to keep it to that step.`);
  refresh();
}

// ---- changing the pattern ----
/** Keep things as they are now, so Undo can come back. Repeats of one change count as one. */
let lastMark = "",
  lastTime = 0,
  edits = 0;
function mark(kind: string) {
  const now = performance.now();
  if (grab?.moved && kind === lastMark) lastTime = now; // one pull on the body is one step, however long it takes
  if (kind !== lastMark || now - lastTime > 900) {
    past.push(keepsake(/^(beat|preset)/.test(kind)));
    if (past.length > 60) past.shift();
    undone = [];
  }
  lastMark = kind;
  lastTime = now;
  edits++;
}
/** All that Undo needs. `beat` is set when tempo or swing is what changed: they belong to every scene, so otherwise they stay. */
const keepsake = (beat: boolean): Keepsake => ({ p: structuredClone(p), gone: structuredClone(gone), preset, beat });
function restore(was: Keepsake) {
  const { tempo, swing, ...rest } = was.p,
    quiet = mutes();
  lastMark = "";
  waiting = [];
  pick = null;
  edits++;
  Object.assign(p, rest);
  quiet.forEach((v, k) => {
    track(k).muted = v;
  }); // muting isn't undone, so nothing starts or stops by surprise
  gone = was.gone;
  preset = was.preset;
  if (was.beat) pace({ tempo, swing });
  if (raw) engine.setMasterVolume(p.masterVolume);
  rows = melodyRows(p);
  rebase();
  remood();
  soon(ALL, 0);
}
function undo() {
  const was = past.pop();
  if (was) {
    undone.push(keepsake(was.beat));
    restore(was);
    return say("Undone.");
  }
  const before = shelved.pop();
  if (!before) return;
  const { scenes: list, cur: at, name } = before;
  edits++;
  scenes = list;
  setName = name;
  input("name").value = name;
  bringOut(at);
  if (on) start();
  say("Back to what you had open before.");
}
function redo() {
  const was = undone.pop();
  if (!was) return;
  past.push(keepsake(was.beat));
  restore(was);
  say("Done again.");
}
const strength = (i: number) => (i ? Math.log2(i & -i) : 4); // how strong a beat is: 0 is the downbeat, odd steps are weakest
/** Give the melody more rows if a note has gone past them. */
function fit() {
  const n = p.melodyTrack.steps.filter(s => s.active).flatMap(s => s.notes);
  if (n.length && (Math.min(...n) < rows[0]! || Math.max(...n) > rows.at(-1)!)) rows = melodyRows(p, [rows[0]! + 3, rows.at(-1)! - 3]);
}
/** The note sounding before step i. */
function before(i: number) {
  const s = p.melodyTrack.steps;
  for (let q = 0; q < s.length; q++) {
    const st = s[at(i - q, MELODY)]!;
    if (st.active && !st.tie && st.notes.length) return st.notes[0]!;
  }
  return rows[rows.length >> 1]!;
}
function put(i: number, k = sel, v = 0.8, m?: number) {
  const st = track(k).steps[i]!;
  if (k === MOOD + 2) st.glitch = anyGlitch(i);
  if (k === MELODY) {
    st.notes = [m ?? before(i)];
    st.tie = st.slide = false;
  }
  st.active = true;
  st.velocity = v;
  if (k === MELODY) fit();
}
/** Remove a hit, or a note with everything it holds. Returns what went, so it can come back. */
function take(i: number) {
  const s = track().steps,
    out: Gone[number][number] = [];
  do {
    out.push({ i, step: structuredClone(s[i]!) });
    s[i]!.active = s[i]!.tie = false;
    i = at(i + 1);
  } while (sel === MELODY && s[i]!.tie && out.length < s.length);
  return out;
}
/** A held step belongs to the note that started it, and `held` is how many steps that note lasts. */
function owner(i: number) {
  const s = track().steps;
  for (let q = 0; q < s.length && s[i]!.tie; q++) i = at(i - 1);
  return i;
}
function held(i: number) {
  const s = p.melodyTrack.steps;
  let n = 1;
  while (n < s.length && s[at(i + n, MELODY)]!.tie) n++;
  return n;
}
function edited(what?: string) {
  if (sel >= MOOD) {
    remood();
    soon(ALL, 50);
  } else soon([sel], 30);
  say(what);
}
/** After the moods change: the room, the picture, and at the next step the sound. */
function remood() {
  if (raw) setRoom(engine, p);
  warp = ALL.map(k => bend(p, k, turnShown[k]));
  dirty = true;
}
/** A glitch that this step can show: no wrong drum where no drum plays, no octave jump without a note. */
function anyGlitch(i: number) {
  const n = p.melodyTrack.steps[i % size(MELODY)]!,
    kinds = [0, 1, 2, 3];
  if (p.drumTracks.some(t => t.steps[i % t.steps.length]!.active)) kinds.push(4);
  if (n.active && !n.tie) kinds.push(5);
  return kinds[Math.floor(Math.random() * kinds.length)]!;
}
/** Keep a mood to chosen steps from now on. One that's turned right down comes up, or placing it would do nothing. */
function placeMood(from = false) {
  const r = track(),
    q = MOOD_KEYS[sel - MOOD]!;
  r.placed = true;
  if (from)
    r.steps.forEach(s => {
      s.active = false;
    });
  if (Math.max(p.surreal[q], ...ALL.map(k => amounts(p, k)[q])) < 0.05) {
    p.surreal = { ...p.surreal, [q]: 0.6 };
    return true;
  }
  return false;
}
function whole(what: "all" | "flip") {
  if (sel < MOOD) return;
  const r = track();
  mark("whole" + what);
  pick = null;
  gone[sel] = [];
  if (what === "all") {
    r.placed = false;
    return edited();
  }
  const was = r.steps.map(s => (r.placed ? s.active : true));
  if (!r.placed) placeMood();
  r.steps.forEach((s, i) => {
    s.active = false;
    if (!was[i]) put(i, sel, 1);
  });
  edited(`${label(sel)} inverted`);
}
const scaleStep = (by: number) => (m: number) => {
  do m += by;
  while (!inScale(p, Math.round(m)));
  return m;
};

/** Whether the open ring has steps to change. A mood that acts everywhere doesn't, so say how to give it some. */
function placedYet() {
  if (sel < MOOD || track().placed) return true;
  say();
  return false;
}
/** Turn the ring. A sounding ring moves together with its picture, so nothing waits for the new measurement. */
function rotate(by: number) {
  if (!placedYet()) return;
  const k = sel;
  mark("turn" + k);
  swap(k, turnRing(track() as unknown as MelodyTrack, by) as unknown as AnyRing);
  for (const x of gone[k]!.flat()) x.i = at(x.i + by);
  if (pick !== null) pick = at(pick + by);
  turn[k]! -= by / size(k);
  const done = `${label(k)} turned ${by > 0 ? "later" : "earlier"}`;
  if (k >= MOOD) return edited(done);
  const slip = Math.round((by * POINTS) / size(k));
  const roll = (x: Float32Array) => x.map((_, i) => x[wrapPoint(i - slip)]!);
  seen[k]!.clear();
  shapes[k] = { h: roll(shapes[k]!.h), to: roll(shapes[k]!.to) };
  sounds[k] = { ...sounds[k]!, notes: sounds[k]!.notes.map(n => ({ ...n, at: (n.at + by / size(k) + 1) % 1 })) };
  latest[k]!++;
  soon([k], 160);
  say(done);
}
/** One more hit: the last one removed if its place is still free, otherwise the middle of the widest gap. */
function more() {
  if (!placedYet()) return;
  const s = track().steps,
    free = [...s.keys()].filter(i => !s[i]!.active);
  if (!free.length) return say(`${label(sel)} is full`);
  mark("hits" + sel);
  while (gone[sel]!.length) {
    const g = gone[sel]!.pop()!;
    if (g.every(x => !s[x.i]!.active)) {
      g.forEach(x => {
        s[x.i] = x.step;
      });
      pick = g[0]!.i;
      return edited(`${label(sel)}, step ${g[0]!.i + 1} back`);
    }
  }
  const reach = (i: number, way: number) => {
    let n = 1;
    while (n < s.length && !s[at(i + way * n)]!.active) n++;
    return n;
  };
  const best =
    free.length === s.length
      ? 0
      : free
          .map(i => {
            const a = reach(i, -1),
              b = reach(i, 1);
            return [a + b, Math.min(a, b), strength(i), i] as const;
          })
          .sort((a, b) => b[0]! - a[0]! || b[1]! - a[1]! || b[2]! - a[2]! || b[3]! - a[3]!)[0]![3];
  const live = s.filter(x => x.active && !x.tie),
    v = live.length ? clamp((live.reduce((q, x) => q + x.velocity, 0) / live.length) * 0.85, 0.3, 1) : 0.8;
  let m: number | undefined;
  if (sel === MELODY) {
    const a = before(best),
      b = live.length ? (s[at(best + reach(best, 1))]!.notes[0] ?? a) : a;
    m = rows[Math.round((rowOf(rows, a) + rowOf(rows, b)) / 2)];
  }
  put(best, sel, sel >= MOOD ? 1 : v, m);
  pick = best;
  hear(best);
  edited(`${label(sel)}, step ${best + 1} added`);
}
/** One hit fewer: the quietest, and of equals the one on the weakest beat. */
function fewer() {
  if (!placedYet()) return;
  const s = track().steps,
    live = [...s.keys()].filter(i => s[i]!.active && !s[i]!.tie);
  if (!live.length) return say(`${label(sel)} is empty`);
  mark("hits" + sel);
  const i = live.sort((a, b) => s[a]!.velocity - s[b]!.velocity || strength(a) - strength(b) || b - a)[0]!;
  gone[sel]!.push(take(i)!);
  pick = null;
  edited(`${label(sel)}, step ${i + 1} removed`);
}
/** Space the hits or notes as evenly as they'll go, keeping how many there are. */
function spreadOut() {
  if (sel >= MOOD || bare()) return;
  const k = sel,
    was = track(),
    now = spreadRing(was as unknown as MelodyTrack, p.rootNote) as unknown as AnyRing;
  if (now === was) return say(`${label(k)} is already even.`);
  mark("spread" + k);
  swap(k, { ...now, steps: now.steps.map(s => structuredClone(s)) });
  gone[k] = [];
  pick = null;
  edited(`${label(k)} spread evenly.`);
}
/** Louder or quieter for a drum. For the melody, every note moves one step of the scale. */
function level(by: number) {
  if (sel >= MOOD) {
    const i = sel - MOOD;
    setKnob(i, Math.round(knob(i) * 20 + by) / 20);
    return refresh();
  }
  if (sel !== MELODY) {
    mark("level" + sel);
    setLoud(sel, clamp(Math.round(track().volume * 20 + by) / 20, 0.05, 1));
    if (!on) hearDrum(sel);
    return edited(`${label(sel)} ${by > 0 ? "louder" : "quieter"}`);
  }
  const s = p.melodyTrack.steps,
    move = scaleStep(by),
    all = s.flatMap(x => (x.active ? x.notes.map(move) : []));
  if (!all.length || Math.min(...all) < 24 || Math.max(...all) > 100) return say("The melody can't go any further");
  mark("level" + sel);
  s.forEach(x => {
    x.notes = x.notes.map(move);
  });
  gone[sel]!.flat().forEach(x => {
    x.step.notes = x.step.notes.map(move);
  });
  fit();
  hear(s.findIndex(x => x.active && !x.tie));
  edited(`Every note ${by > 0 ? "higher" : "lower"}`);
}
/** The picked step on its own: louder or quieter, or higher or lower for a note. */
function one(by: number) {
  if (pick === null) return say("Pick a step on the circle first");
  const i = owner(pick),
    st = track().steps[i]!;
  if (!st.active) return;
  mark("one" + i);
  if (sel === MELODY) {
    const to = st.notes.map(scaleStep(by));
    if (Math.min(...to) < 24 || Math.max(...to) > 100) return;
    st.notes = to;
    fit();
  } else st.velocity = clamp(Math.round(st.velocity * 10 + by) / 10, 0.1, 1);
  hear(i);
  edited();
}
/** Make the note on step i last n steps, stopping short of the next note. Returns how long it came out. */
function stretch(i: number, n: number) {
  const s = p.melodyTrack.steps;
  const to = (q: number) => at(i + q, MELODY);
  for (let q = held(i) - 1; q > 0; q--) s[to(q)]!.active = s[to(q)]!.tie = false;
  let q = 1;
  for (; q < Math.min(n, s.length) && !s[to(q)]!.active; q++) s[to(q)] = { ...structuredClone(s[i]!), tie: true, slide: false };
  return q;
}
/** What's under the pointer in the melody: the note that covers this step, and which of its pitches, if the pointer is on one. */
function noteAt({ i: from, row = 0, reach = 1 }: { i: number; row?: number; reach?: number }): { i?: number; st?: MelodyStep; note?: number } {
  const i = owner(from),
    st = p.melodyTrack.steps[i]!;
  if (!st.active) return {};
  const near = st.notes.reduce((a, b) => (Math.abs(rowOf(rows, b) - row) < Math.abs(rowOf(rows, a) - row) ? b : a));
  return { i, st, note: Math.abs(rowOf(rows, near) - row) <= reach ? near : undefined };
}
/** Stack another note on the picked one, a third above the top in this scale, or take the top one off. */
function chord(by: number) {
  if (sel !== MELODY || pick === null) return;
  const i = owner(pick),
    st = p.melodyTrack.steps[i]!;
  if (!st.active) return;
  st.notes.sort((a, b) => a - b);
  if (by < 0 && st.notes.length < 2) return say("That's one note already.");
  if (by > 0 && (st.notes.length > 5 || st.notes.at(-1)! > 96)) return say("That's as big as it gets.");
  mark("chord" + i);
  if (by < 0) st.notes.pop();
  else st.notes.push(scaleStep(1)(scaleStep(1)(st.notes.at(-1)!)));
  fit();
  hear(i);
  edited();
}
function hold(by: number) {
  if (sel === MOOD + 2 && pick !== null && track().steps[pick]!.active) {
    mark("glitch" + pick);
    const s = track().steps[pick]!,
      n = GLITCHES.length;
    s.glitch = (s.glitch + by + n) % n;
    hear(pick);
    return edited();
  }
  if (pick === null || sel !== MELODY) return;
  const s = p.melodyTrack.steps,
    i = owner(pick),
    n = held(i);
  if (!s[i]!.active) return;
  const end = at(i + n);
  if (by > 0) {
    if (n >= s.length || s[end]!.active) return say("The next note is in the way");
    mark("hold" + i);
    s[end] = { ...structuredClone(s[i]!), tie: true, slide: false };
  } else {
    if (n < 2) return;
    mark("hold" + i);
    s[at(end - 1)]!.active = s[at(end - 1)]!.tie = false;
  }
  pick = i;
  hear(i);
  edited();
}
/** Move the picked step to the next filled one. */
function walk(by: number) {
  const s = track().steps,
    live = [...s.keys()].filter(i => s[i]!.active && !s[i]!.tie);
  if (!live.length || (sel >= MOOD && !track().placed)) return;
  const a = pick === null ? (by > 0 ? -1 : size()) : owner(pick);
  pick = by > 0 ? (live.find(i => i > a) ?? live[0]!) : (live.findLast(i => i < a) ?? live.at(-1)!);
  hear(pick);
  say(`${label(sel)}, step ${pick + 1}`);
}
/** What the buttons with a data-do and the keyboard do. */
const DO: Record<string, () => void> = {
  prev: () => walk(-1),
  next: () => walk(1),
  smaller: () => resize(-1),
  bigger: () => resize(1),
  left: () => rotate(-1),
  right: () => rotate(1),
  fewer,
  more,
  quieter: () => level(-1),
  louder: () => level(1),
  down: () => one(-1),
  up: () => one(1),
  thinner: () => chord(-1),
  thicker: () => chord(1),
  shorter: () => hold(-1),
  longer: () => hold(1),
  oct0: () => octave(-1),
  oct1: () => octave(1),
  scope: () => setScope(scope === "all" ? "one" : "all"),
  latch: () => {
    if (arp.order !== "Off") setArp({ latch: !arp.latch });
  },
  clear: clearLayer,
  mute: () => mute(who),
  roll: () => roll("this"),
  rollAll: () => roll("all"),
  all: () => whole("all"),
  flip: () => whole("flip"),
  mood: () => choose(sel >= MOOD ? MOOD + ((sel - MOOD + 1) % 5) : MOOD),
  moodBack: () => choose(sel >= MOOD ? MOOD + ((sel - MOOD + 4) % 5) : 13),
};

// ---- the circle: what you press is what changes ----
/** The step under the pointer, and for the melody the row. */
function where(e: PointerEvent): Spot {
  const b = cv.getBoundingClientRect(),
    x = ((e.clientX - b.left - b.width / 2) / b.width) * 1000,
    y = ((e.clientY - b.top - b.height / 2) / b.width) * 1000,
    r = Math.hypot(x, y),
    [R, room] = aim[slot()]!;
  const px = b.width / 1000,
    reach = Math.max(0.9, (e.pointerType === "mouse" ? 6 : 13) / ((room / rows.length) * px)); // how many rows off still counts as on the note
  return {
    r,
    px: r * px,
    reach,
    x,
    y,
    i: r < HUB ? -1 : Math.floor((((Math.atan2(y, x) + TAU / 4) / TAU + 1) % 1) * size()) % size(),
    row: r < HUB ? moodAt((Math.atan2(y, x) + TAU / 4) / TAU + 1) : clamp(Math.floor(((r - R) / room) * rows.length), 0, rows.length - 1),
  };
}
/** A press on the body. Let go without moving and it plays or stops. Move and it pulls the mood on that side. */
let grab: { id: number; mood: number; x: number; y: number; r: number; from: number; moved: boolean } | null = null;
function pull(e: PointerEvent) {
  const q = where(e),
    g = grab!;
  if (!g.moved) {
    if (Math.hypot(q.x - g.x, q.y - g.y) * (cv.clientWidth / 1000) < (e.pointerType === "mouse" ? 4 : 9)) return;
    g.moved = true;
    if (g.r < 34) g.mood = moodAt((Math.atan2(q.y - g.y, q.x - g.x) + TAU / 4) / TAU + 1); // from the very middle, the way you set off says which
    g.from = knob(g.mood);
    letGoOfKeys();
  }
  setKnob(g.mood, g.from + along(g.mood, q.x - g.x, q.y - g.y) / REACH);
}
cv.onpointerdown = e => {
  const q = where(e);
  if (e.button || drag || grab) return;
  e.preventDefault();
  letGoOfKeys();
  try {
    cv.setPointerCapture(e.pointerId);
  } catch {}
  if (q.i < 0) {
    grab = { id: e.pointerId, mood: q.row, x: q.x, y: q.y, r: q.r, from: 0, moved: false };
    dirty = true;
    return;
  }
  mark("press" + performance.now());
  const begin = {
    id: e.pointerId,
    last: q.i,
    r: q.r,
    px: q.px,
    x: e.clientX,
    y: e.clientY,
    from: 0,
    m: 0,
    row: q.row,
    all: false,
    long: 1,
    grip: 0,
    travel: 0,
    extra: false,
  };
  if (sel >= MOOD) {
    const r = track(),
      first = !r.placed,
      raised = placeMood(first),
      s = r.steps[q.i]!,
      was = s.active;
    pick = q.i;
    over = q;
    drag = { ...begin, i: q.i, was, from: 1 };
    if (!was) {
      put(q.i, sel, 1);
      hear(q.i);
    }
    drag.from = s.velocity;
    drag.say = raised
      ? `${label(sel)} was off, so it's now at 60.`
      : first
        ? `${label(sel)} now acts only where you put it. "Everywhere" puts it back.`
        : undefined;
    return edited(drag.say);
  }
  if (sel === MELODY) {
    const { i, st, note } = noteAt(q),
      m = note ?? rows[q.row]!;
    drag = {
      ...begin,
      i: i ?? q.i,
      m,
      was: note !== undefined,
      all: e.shiftKey,
      long: i === undefined ? 1 : held(i),
      grip: i === undefined ? 0 : at(q.i - i),
      extra: i !== undefined && note === undefined,
    };
    pick = drag.i;
    over = q;
    if (i === undefined) put(q.i, MELODY, 0.8, m);
    else if (st && note === undefined) st.notes = [...st.notes, m].sort((a, b) => a - b);
    if (!drag.was) hear(drag.i);
    return edited();
  }
  const s = track().steps,
    i = owner(q.i),
    was = s[i]!.active;
  drag = { ...begin, i: was ? i : q.i, was };
  pick = drag.i;
  over = q;
  if (!was) {
    put(q.i);
    hear(q.i);
  }
  drag.from = s[drag.i]!.velocity;
  edited();
};
cv.onpointermove = e => {
  if (grab) {
    if (e.pointerId === grab.id) pull(e);
    return;
  }
  const q = where(e);
  if (!drag) {
    if (e.pointerType === "mouse" && (over?.i !== q.i || over?.row !== q.row)) {
      over = q;
      dirty = true;
    }
    return;
  }
  if (e.pointerId !== drag.id) return;
  if (sel >= MOOD) {
    // sideways sweeps steps on, or off if you began on a filled one. Outward is more
    const s = track().steps;
    if (drag.moved !== "level" && q.i >= 0 && q.i !== drag.last && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 9) {
      const way = at(q.i - drag.last) <= size() / 2 ? 1 : -1;
      if (!drag.moved && drag.was) s[drag.i]!.active = false;
      while (drag.last !== q.i) {
        drag.last = at(drag.last + way);
        if (drag.was) s[drag.last]!.active = false;
        else if (!s[drag.last]!.active) put(drag.last, sel, 1);
      }
      drag.moved = "sweep";
      pick = drag.was ? null : q.i;
      over = q;
      edited(drag.say);
    } else if (drag.moved !== "sweep" && (drag.moved || Math.abs(q.px - drag.px) >= (e.pointerType === "mouse" ? 6 : 11))) {
      drag.moved = "level";
      s[drag.i]!.velocity = clamp(drag.from + (q.r - drag.r) / aim[MOOD]![1], 0.1, 1);
      edited(drag.say);
    }
    return;
  }
  if (sel === MELODY) {
    // whichever way you set off first is what the drag does: in or out for pitch, sideways for length
    const out = Math.abs(q.px - drag.px),
      side = Math.abs(Math.hypot(e.clientX - drag.x, e.clientY - drag.y) ** 2 - out ** 2) ** 0.5;
    if (!drag.moved && Math.max(out, side) < (e.pointerType === "mouse" ? 4 : 9)) return;
    const st = p.melodyTrack.steps[drag.i]!;
    const { m: note } = drag;
    if (!drag.moved) {
      drag.moved = side > out ? "long" : "pitch";
      if (drag.moved === "long" && drag.extra) st.notes = st.notes.filter(m => m !== note);
    } // you meant the note beside the pointer, not a new one
    if (drag.moved === "long") {
      if (q.i < 0 || q.i === drag.last) return;
      const step = at(q.i - drag.last);
      drag.travel += step <= size() / 2 ? step : step - size();
      drag.last = q.i;
      const want = clamp(drag.long + drag.travel, 1, size()),
        n = stretch(drag.i, want);
      over = q;
      edited(n < want ? "The next note is in the way." : `Held for ${n} step${n > 1 ? "s" : ""}`);
    } else if (q.row !== drag.row) {
      const by = Math.round(rows[q.row]! - drag.m);
      drag.row = q.row;
      if (!by) return;
      if (drag.all) st.notes = st.notes.map(m => m + by);
      else st.notes = st.notes.map(m => (m === note ? m + by : m));
      drag.m += by;
      over = q;
      hear(drag.i);
      edited();
    }
    return;
  }
  if (!drag.moved && Math.abs(q.px - drag.px) < (e.pointerType === "mouse" ? 4 : 9)) return; // a shaky press is still a press
  drag.moved = "level";
  track().steps[drag.i]!.velocity = clamp(drag.from + (q.r - drag.r) / aim[sel]![1] / track().volume, 0.1, 1);
  edited();
};
cv.onpointerup = e => {
  if (grab?.id === e.pointerId) {
    if (!grab.moved) toggle();
    grab = null;
    if (e.pointerType !== "mouse") over = null;
    dirty = true;
    return;
  }
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null;
  if (sel === MELODY) {
    const st = p.melodyTrack.steps[d.i]!;
    if (d.was && !d.moved) {
      if (st.notes.length > 1) {
        st.notes = st.notes.filter(m => m !== d.m);
        hear(d.i);
      } else {
        gone[MELODY]!.push(take(d.i)!);
        pick = null;
      }
    }
    st.notes = [...new Set(st.notes)].sort((a, b) => a - b);
    if (d.moved === "long") hear(d.i);
  } else if (d.was && !d.moved) {
    take(d.i);
    pick = null;
  } else if (d.moved && d.moved !== "sweep") hear(d.i);
  if (e.pointerType !== "mouse") over = null;
  if (sel === MELODY) fit();
  edited(d.say);
};
cv.onpointercancel = () => {
  grab = drag = over = null;
  dirty = true;
};
cv.onpointerleave = () => {
  if (!drag) {
    over = null;
    dirty = true;
  }
};

// ---- everything else ----
// A slider moves every ring, or only the one you picked. A ring you've moved by itself keeps its place in proportion when all of them move.
// Number -1 is loudness, the rest are the moods.
const knob = (q: number) => (q < 0 ? (scope === "one" ? track(who).volume : p.mix) : (scope === "one" ? amounts(p, who) : p.surreal)[MOOD_KEYS[q]!]);
function setLoud(k: number, v: number) {
  track(k).volume = v;
  p.levels[k] = { v, a: p.mix };
}
function setKnob(q: number, v: number) {
  v = clamp(v);
  mark(`knob${q}${scope}${who}`);
  if (q < 0) {
    if (scope === "one") setLoud(who, v);
    else {
      p.mix = v;
      ALL.forEach(k => {
        track(k).volume = follow(p.levels[k], v);
      });
    }
  } else if (scope === "one") {
    const own = (p.own[who] ??= Array<Own | null>(5).fill(null));
    own[q] = { v, a: p.surreal[MOOD_KEYS[q]!] };
  } else p.surreal = { ...p.surreal, [MOOD_KEYS[q]!]: v };
  remood();
  if (scope === "one") soon([who]);
  else soon(ALL);
  refresh();
}
function setScope(to: typeof scope) {
  scope = to;
  say(
    to === "all"
      ? "The sliders move every ring. One you've set by itself moves along in proportion."
      : `The sliders move only ${label(who)}. Pick another pad to move that one.`,
  );
}
/** Let go of a ring's own moods, or of everybody's. */
function match() {
  mark("match" + performance.now());
  if (scope === "one") p.own[who] = null;
  else p.own = p.own.map(() => null);
  remood();
  soon(ALL);
  say(scope === "one" ? `${label(who)} has the same moods as the rest again.` : "Every ring has the same moods again.");
}
// ---- starting a layer over ----
const bare = (k = sel) => (k >= MOOD ? track(k).placed && !track(k).steps.some(s => s.active) : !track(k).steps.some(s => s.active));
/** Empty the open layer. If it's empty already, bring back what the preset had. */
function clearLayer() {
  const k = sel,
    had = bare();
  mark("clear" + performance.now());
  pick = null;
  gone[k] = [];
  if (!had) {
    forgetSpare(track());
    track().steps.forEach(s => {
      s.active = false;
      if (k === MELODY) s.tie = false;
    });
    if (k >= MOOD) track().placed = true;
    edited(`${label(k)} cleared. Press again for what the preset had.`);
    return;
  }
  const was = applyPreset(preset);
  if (k === MELODY) inKey(was.melodyTrack, was, p);
  if (k >= MOOD) {
    p.moodRings[k - MOOD] = was.moodRings[k - MOOD]!;
    p.surreal = { ...p.surreal, [MOOD_KEYS[k - MOOD]!]: was.surreal[MOOD_KEYS[k - MOOD]!] };
  } else {
    const muted = track().muted,
      v = track().volume;
    if (k === MELODY) {
      p.melodyTrack = was.melodyTrack;
      rows = melodyRows(p);
    } else p.drumTracks = p.drumTracks.map((t, q) => (q === k ? was.drumTracks[k]! : t));
    track().muted = muted;
    track().volume = v;
  }
  edited(`${label(k)} is back to the preset.`);
}
// ---- randomizing ----
type Roll = "this" | "drums" | "melody" | "effects" | "all";
function roll(what: Roll) {
  mark("roll" + performance.now());
  const feel = newFeel(),
    all = what === "all",
    drum = (k: number) => {
      rollDrum(p.drumTracks[k]!, k, feel, what === "this");
      gone[k] = [];
    };
  const name = { this: `New ${label(sel)}`, drums: "New drums", melody: "New melody", effects: "New moods and voice", all: "Everything is new" }[
    what
  ];
  pick = null;
  if (what === "this") {
    if (sel === MELODY) rollMelody(p, base);
    else if (sel < MELODY) drum(sel);
    else {
      const q = sel - MOOD;
      p.surreal = { ...p.surreal, [MOOD_KEYS[q]!]: between(0.25, 0.9) };
      rollPlaces(p, q, anyGlitch);
    }
  }
  if (all || what === "drums") for (let k = 0; k < 8; k++) drum(k);
  if (all || what === "melody") rollMelody(p, base);
  if (all || what === "effects") rollEffects(p, anyGlitch);
  gone[MELODY] = [];
  rows = melodyRows(p);
  if (place[sel]) aim = places(sel);
  remood();
  soon(ALL, 0);
  if (!on) say(`${name}. Press play to hear it, or Undo to go back.`);
  else say(`${name}. Undo goes back.`);
}
let keyed: number[] = []; // the notes on the eight keys
let preset = "Blank Canvas";
/** The voice belongs to the melody, so changing it opens the melody, and plays a note if nothing is playing. */
let taste = 0;
function changeVoice(kind: string | number, act: () => void) {
  mark("voice" + kind);
  act();
  if (sel !== MELODY) choose(MELODY);
  refresh();
  soon([MELODY], 30);
  clearTimeout(taste);
  if (!on)
    taste = setTimeout(() => {
      const s = p.melodyTrack.steps,
        i = pick !== null && s[owner(pick)]!.active ? owner(pick) : s.findIndex(x => x.active && !x.tie);
      hearNotes(i < 0 ? [base] : s[i]!.notes, 0.8, 3);
    }, 90);
}
/** Put a preset in the open scene. It brings its own tempo only if no other scene has to live with it. */
function load(which: string) {
  mark("preset" + performance.now());
  const { tempo, swing, ...q } = applyPreset(which),
    alone = scenes.every((s, i) => i === cur || !s);
  solo = null;
  preset = which;
  Object.assign(p, q);
  if (alone) pace({ tempo, swing });
  gone = blanks();
  waiting = [];
  pick = null;
  turn.fill(0);
  rows = melodyRows(p);
  base = 0;
  rebase();
  if (raw) engine.setMasterVolume(p.masterVolume);
  remood();
  remeasure(ALL);
  say(alone ? undefined : `${ABCD[cur]} is now ${which === "Blank Canvas" ? "empty" : which}, at the tempo you had.`);
}
const blanks = (): Gone => Array.from({ length: 14 }, () => []);
/** Put the note keys in the octave the melody sits in, unless they're already in reach of it. */
function rebase() {
  const mid = rows[rows.length >> 1]!,
    tone = p.rootNote % 12;
  let b = tone + 12 * Math.floor((base || 0) / 12);
  if (!base) {
    b = tone + 12;
    while (b + 12 < mid) b += 12;
  }
  while (b > 84) b -= 12;
  base = Math.max(24, b);
}

// ---- tempo, swing, key and scale ----
type Beat = Partial<Pick<PatternState, "tempo" | "swing">>;
type Key = Pick<PatternState, "rootNote" | "scale">;
/** Every scene keeps the same time. A change while it plays carries on from the step it's on. */
function pace(what: Beat) {
  Object.assign(p, what);
  scenes.forEach((s, i) => {
    if (s && i !== cur) {
      Object.assign(s.p, what);
      s.seen.forEach(c => c.clear());
    }
  });
  if (on) begun = grid - next * stepSeconds(p);
  else if (raw) arpFrom = engine.currentTime;
  arpWay = null;
}
function setBeat(what: Beat) {
  mark("beat" + Object.keys(what));
  pace(what);
  soon(ALL, 220);
  refresh();
}
/** Move a tune from one key and scale to another. Scales of the same size swap step for step, otherwise each note goes to the nearest one there is. */
function inKey(tune: Pick<MelodyTrack, "steps" | "spare">, from: Key, to: Key) {
  let by = (((to.rootNote - from.rootNote) % 12) + 12) % 12;
  if (by > 6) by -= 12;
  const A = SCALES[from.scale]!,
    B = SCALES[to.scale]!,
    root = from.rootNote + by;
  const move = (m: number) => {
    let out = m + by;
    if (from.scale !== to.scale) {
      const d = m - from.rootNote,
        oct = Math.floor(d / 12),
        j = A.indexOf(d - oct * 12),
        near = [...B, B[0]! + 12].reduce((a, b) => (Math.abs(b - (d - oct * 12)) < Math.abs(a - (d - oct * 12)) ? b : a));
      out = root + oct * 12 + (j >= 0 && A.length === B.length ? B[j]! : near);
    }
    while (out < 24) out += 12;
    while (out > 100) out -= 12;
    return out;
  };
  for (const s of [...tune.steps, ...(tune.spare ?? [])]) s.notes = [...new Set(s.notes.map(move))].sort((a, b) => a - b);
  return move;
}
let tuneWas: (Key & { tune: Pick<MelodyTrack, "steps" | "spare"> }) | null = null;
function setKey(tone: number, scale: string) {
  const again = lastMark === "key" ? tuneWas : null;
  mark("key");
  // Trying one scale after another always starts from the tune you had
  const origin = again ?? { rootNote: p.rootNote, scale: p.scale, tune: structuredClone({ steps: p.melodyTrack.steps, spare: p.melodyTrack.spare }) };
  tuneWas = origin;
  const tune = structuredClone(origin.tune);
  let by = (((tone - origin.rootNote) % 12) + 12) % 12;
  if (by > 6) by -= 12;
  const was = { rootNote: p.rootNote, scale: p.scale };
  p.rootNote = origin.rootNote + by;
  if (p.rootNote < 24) p.rootNote += 12;
  p.scale = scale;
  inKey(tune, origin, p);
  Object.assign(p.melodyTrack, tune);
  const move = inKey({ steps: [] }, was, p);
  for (const [id, m] of down) down.set(id, move(m));
  gone[MELODY] = [];
  rows = melodyRows(p);
  rebase();
  remood();
  soon(ALL, 30);
  say(`Now in ${NOTE_NAMES[tone]} ${SCALE_NAMES[scale]}. The melody and the note keys follow.`);
}

// ---- how many steps a ring has ----
function resize(by: number) {
  if (!placedYet()) return;
  const n = clamp(size() + by, MIN_RING, BAR),
    k = sel;
  if (n === size()) return say(by > 0 ? `${BAR} steps is the longest.` : "Two steps is the shortest.");
  mark("size" + k);
  if (k === MELODY)
    for (const s of track().steps) {
      if (!s.tie) break;
      s.active = s.tie = false;
    } // a note held over the end can't stay joined up
  swap(k, resizeRing(track() as unknown as MelodyTrack, n) as unknown as AnyRing);
  if (k === MELODY) {
    const s = track().steps;
    s.forEach((x, i) => {
      if (x.tie && !(i && s[i - 1]!.active)) x.active = x.tie = false;
    });
  }
  gone[k] = [];
  if (pick !== null && pick >= n) pick = null;
  turn[k] = 0;
  const rings = [...ALL.filter(q => !track(q).muted && !bare(q)).map(size), ...p.moodRings.filter(r => r.placed).map(r => r.steps.length)],
    bars = rings.reduce(commonLength, BAR) / BAR;
  if (k >= MOOD) remood();
  else warp[k] = bend(p, k, (turnShown[k] = 0));
  edited(
    `${label(k)} goes round every ${n} steps.${bars > 500 ? " It will be ages before all the rings line up again." : bars > 1 ? ` All the rings line up again after ${bars} bars.` : ""}`,
  );
}

// ---- scenes: four versions of the loop to move between ----
let scenes: (OpenScene | null)[] = Array(SCENES).fill(null);
let cur = 0;
let queued: number | null = null; // the scene that comes in on the next beat one
/** What was open before each link, saved loop or New, latest last. Undo goes back through them. */
let shelved: { scenes: (OpenScene | null)[]; cur: number; name: string }[] = [];
const SHELF = 5;
let setName = "";
function stash() {
  scenes[cur] = { p, preset, gone, past, seen };
}
function bringOut(i: number) {
  if (solo && scenes[cur]?.p === p) {
    solo.was.forEach((v, k) => {
      track(k).muted = v;
    });
  }
  solo = null;
  cur = i;
  ({ p, preset, gone, past, seen } = scenes[i]!);
  undone = [];
  waiting = [];
  taking.clear();
  pick = over = drag = null;
  lastMark = "";
  turn.fill(0);
  rows = melodyRows(p);
  rebase();
  if (raw) engine.setMasterVolume(p.masterVolume);
  remood();
  latest = latest.map(n => n + 1);
  const blank = ALL.filter(k => !seen[k]!.has(0));
  ALL.forEach(k => {
    if (seen[k]!.has(0)) show(k, 0);
    else turnShown[k] = 0;
  });
  if (blank.length) remeasure(blank);
  refresh();
}
/** The queued scene takes over on beat one and starts from its top. */
function turnTo() {
  land(true);
  stash();
  const i = queued!;
  queued = null;
  bringOut(i);
  begun = grid;
  beats.forEach(b => {
    b[0] -= next;
  });
  next = 0;
  flowing = true;
  arpWay = null;
  lastArp = lastTake = -1;
  played.length = 0;
  say(`Scene ${ABCD[i]}.`);
}
const twin = (s: OpenScene): OpenScene => ({
  p: structuredClone(s.p),
  preset: s.preset,
  gone: blanks(),
  past: [],
  seen: s.seen.map(c => new Map(c)),
});
function scene(i: number) {
  if (i === cur) {
    const was = queued;
    queued = null;
    return say(was === null ? `This is scene ${ABCD[i]}. Pick an empty one to copy it and try something.` : `Staying on ${ABCD[i]}.`);
  }
  if (!scenes[i]) {
    stash();
    scenes[i] = twin(scenes[cur]!);
    edits++;
    const from = cur,
      t = [...turnShown],
      at0 = turn;
    bringOut(i);
    t.forEach((n, k) => {
      if (seen[k]!.has(n)) show(k, n);
    });
    turn = at0;
    return say(`${ABCD[i]} starts as a copy of ${ABCD[from]}. Change anything, and ${ABCD[from]} stays as it was.`);
  }
  if (on) {
    queued = i;
    return say(`Scene ${ABCD[i]} comes in on beat one.`);
  }
  stash();
  bringOut(i);
  say(`Scene ${ABCD[i]}.`);
}
/** Hold a scene to put a copy of this one there. Undo, once you're in it, brings back what it had. */
function copyTo(i: number) {
  if (i === cur) return;
  stash();
  const old = scenes[i],
    new1 = twin(scenes[cur]!);
  if (old) {
    new1.past = [...old.past, { p: structuredClone(old.p), gone: old.gone, preset: old.preset, beat: false }];
  }
  scenes[i] = new1;
  if (queued === i) queued = null;
  edits++;
  say(`${ABCD[i]} is now a copy of ${ABCD[cur]}.${old ? " Undo in there brings back what it had." : ""}`);
}

// ---- keeping it ----
/** An undo step, written small. */
type SmallStep = SmallPattern & { preset: string; beat: boolean };
/** What the screen remembers about itself. */
interface View {
  sel: number;
  arp: Arp;
}
/** What's open, ready to be written down. */
function wholeSet(): LoopSet {
  stash();
  return { scenes: scenes.map(s => s && { pattern: s.p, preset: s.preset }), cur, name: setName };
}
/** The same as text. Hearing one ring alone is for now only, so what's kept is how the mutes were before it. */
function pack() {
  const now = mutes(),
    put = (list: boolean[]) =>
      list.forEach((v, k) => {
        track(k).muted = v;
      });
  if (solo) put(solo.was);
  const text = packSet(wholeSet());
  put(now);
  return text;
}
const openScene = (p: PatternState, preset: string, past: Keepsake[] = []): OpenScene => ({
  p,
  preset,
  gone: blanks(),
  past,
  seen: ALL.map(() => new Map()),
});
const openScenes = (set: LoopSet, pasts?: (SmallStep[] | null)[]): (OpenScene | null)[] =>
  set.scenes.map(
    (s, i) =>
      s &&
      openScene(
        s.pattern,
        s.preset,
        (pasts?.[i] ?? []).map(small => ({ p: grow(small), gone: blanks(), preset: knownPreset(small.preset), beat: small.beat })),
      ),
  );
/** Swap everything for another set of scenes. Undo brings back what was open. */
function openSet(set: LoopSet, note: string) {
  if (solo) {
    solo.was.forEach((v, k) => {
      track(k).muted = v;
    });
    solo = null;
  }
  stash();
  shelved = [...shelved, { scenes: [...scenes], cur, name: setName }].slice(-SHELF);
  edits++;
  queued = null;
  scenes = openScenes(set);
  setName = set.name;
  input("name").value = setName;
  down.clear();
  bringOut(set.cur);
  if (on) start();
  shelves();
  say(note);
}

let saving = 0,
  works = true,
  lastKept = "";
/** Everything that has to survive closing the page. */
function work(): Work<View, SmallStep> {
  return {
    now: pack(),
    view: { sel, arp: { ...arp, latch: false } },
    past: scenes.map(s => s && s.past.slice(-KEPT_STEPS).map(q => ({ ...shrink(q.p), preset: q.preset, beat: q.beat }))),
    shelf: shelved.map(was => packSet({ scenes: was.scenes.map(s => s && { pattern: s.p, preset: s.preset }), cur: was.cur, name: was.name })),
  };
}
function touch() {
  if (booted && !saving) saving = setTimeout(keep, 600);
}
/** Only writes when something has changed, so an old tab left open can't write over newer work. */
function keep() {
  clearTimeout(saving);
  saving = 0;
  if (drag) return touch();
  const now = work(),
    text = JSON.stringify(now);
  if (text === lastKept) return;
  lastKept = text;
  const did = keepWork(now);
  if (did !== works) {
    works = did;
    shelves();
  }
}

let listed = "";
/** The named loops, and whether saving works. */
function shelves() {
  const list = listLoops(),
    name = input("name").value.trim();
  $("kept").textContent = works
    ? "Everything saves as you go, in this browser. A link carries all four scenes to another one."
    : "This browser won't let the page save. Copy a link, or your work goes when you close it.";
  $("save").textContent = list.some(v => v.name === name) ? "Save over" : "Save";
  const key = JSON.stringify(list.map(v => [v.id, v.name]));
  if (key === listed) return;
  listed = key;
  $("loops").replaceChildren(
    ...list.map(loop => {
      const row = document.createElement("div"),
        go = document.createElement("button"),
        x = document.createElement("button");
      go.textContent = loop.name;
      x.textContent = "Delete";
      x.setAttribute("aria-label", `Delete ${loop.name}`);
      let sure = 0;
      go.onclick = () => {
        go.blur();
        const now = listLoops().find(q => q.id === loop.id);
        try {
          openSet(unpackSet(now!.data), `Opened ${loop.name}. Undo goes back to what you had.`);
        } catch {
          $("kept").textContent = `${loop.name} can't be read.`;
        }
      };
      x.onclick = () => {
        if (!sure) {
          x.textContent = "Sure?";
          sure = setTimeout(() => {
            sure = 0;
            x.textContent = "Delete";
          }, 3000);
          return;
        }
        clearTimeout(sure);
        deleteLoop(loop.id);
        shelves();
        say(`${loop.name} deleted.`);
      };
      row.append(go, x);
      return row;
    }),
  );
}
function saveAs() {
  const used = listLoops().map(v => v.name);
  let name = input("name").value.trim().slice(0, 40),
    n = 1;
  if (!name) {
    while (used.includes(`Loop ${n}`)) n++;
    name = `Loop ${n}`;
  }
  setName = input("name").value = name;
  const { saved, over } = saveLoop(name, pack());
  works = saved;
  shelves();
  say(!saved ? "This browser won't let the page save." : over ? `Saved over ${name}.` : `Saved as ${name}.`);
}

// ---- taking it elsewhere ----
/** Let a button say what happened, then go back to its name. */
function answer(id: string, text: string) {
  const b = $(id);
  b.dataset.was ??= b.textContent ?? "";
  b.textContent = text;
  clearTimeout(answers.get(id));
  answers.set(
    id,
    setTimeout(() => {
      b.textContent = b.dataset.was!;
    }, 2200),
  );
  say(text);
}
const answers = new Map<string, number>();
async function copyLink() {
  const link = encodeLink(unpackSet(pack())).then(hash => `${location.origin}${location.pathname}#${hash}`);
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": link.then(text => new Blob([text], { type: "text/plain" })) })]);
    answer("link", "Copied");
  } catch {
    // Safari only allows this if it starts before the link is ready
    try {
      await navigator.clipboard.writeText(await link);
      answer("link", "Copied");
    } catch {
      history.replaceState(null, "", await link);
      answer("link", "In address bar");
    }
  }
}
/** A file is the open scene, once round. */
const fileName = (end: string) => {
  const words = [setName || (preset === "Blank Canvas" ? "loop" : preset), scenes.filter(Boolean).length > 1 ? ABCD[cur] : ""];
  return `symphonia-${words
    .join(" ")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")}.${end}`;
};
async function saveWav() {
  const b = btn("wav"),
    name = fileName("wav");
  b.disabled = true;
  b.textContent = "Rendering";
  stash();
  try {
    downloadBlob(await exportWav(structuredClone(p)), name);
    b.textContent = "WAV";
    answer("wav", "Saved");
  } catch (e) {
    console.error("WAV export failed", e);
    b.textContent = "WAV";
    answer("wav", "Failed");
  } finally {
    b.disabled = false;
  }
}
function saveMidi() {
  downloadBlob(exportMidi(p), fileName("mid"));
  answer("midi", "Saved");
}
/** Open the loop a link holds, on top of what was here. */
async function openLink() {
  const { hash, pathname, search } = location;
  if (!isLoopLink(hash)) return;
  history.replaceState(null, "", pathname + search);
  const set = await decodeLink(hash);
  if (set) openSet(set, "Opened from a link. Undo goes back to what you had.");
  else {
    tab("set");
    $("kept").textContent = "That link can't be read, so nothing has changed.";
  }
}
/** Call back with a slider's number as it moves, and with a menu's choice once it's made. */
const slider = (id: string, act: (value: number) => void) => {
  input(id).oninput = () => act(+input(id).value);
};
const menu = (id: string, act: (value: string) => void) => {
  select(id).onchange = () => {
    act(select(id).value);
    select(id).blur();
  };
};
/** Buttons act on touch-down, and let go of the keyboard so the arrows and space keep working. */
function button(b: HTMLElement, act: () => void, again = false) {
  let t = 0;
  const off = () => {
    clearTimeout(t);
    clearInterval(t);
  };
  b.onpointerdown = e => {
    if (e.button) return;
    e.preventDefault();
    letGoOfKeys();
    act();
    if (again) {
      off();
      t = setTimeout(() => {
        t = setInterval(act, 110);
      }, 380);
    }
  };
  b.onpointerup = b.onpointercancel = b.onpointerleave = off;
  b.onclick = e => {
    if (!e.detail) act();
  };
  b.oncontextmenu = e => e.preventDefault();
}
all("[data-k]", $("rings")).forEach(b => button(b, () => pad(+b.dataset.k!)));
all("[data-mute]", $("rings")).forEach(b => {
  // press to mute, hold to hear only this one
  const k = +b.dataset.mute!;
  let t = 0;
  const off = () => clearTimeout(t);
  b.onpointerdown = e => {
    if (e.button) return;
    e.preventDefault();
    const was = mutes(),
      kept = solo;
    mute(k);
    t = setTimeout(() => {
      setMutes(was);
      solo = kept;
      hearOnly(k);
    }, 380);
  };
  b.onpointerup = b.onpointercancel = b.onpointerleave = off;
  b.onclick = e => {
    if (!e.detail) mute(k);
  };
  b.oncontextmenu = e => e.preventDefault();
});
all("[data-roll]").forEach(b => button(b, () => roll(b.dataset.roll as Roll)));
button($("clear"), clearLayer);
button($("sAll"), () => setScope("all"));
button($("sOne"), () => setScope("one"));
button($("match"), match);
for (const [t, id] of FOLDERS) button($("t" + id), () => tab(open === t ? "" : t));
button($("dice"), () => {
  const now = !$("rolls").hidden;
  $("rolls").hidden = now;
  $("dice").setAttribute("aria-expanded", String(!now));
});
all("button", $("scenes")).forEach(b => {
  // press to go there, hold to copy this one there
  const i = +b.dataset.scene!;
  let t = 0;
  const off = () => {
    clearTimeout(t);
    t = 0;
  };
  b.onpointerdown = e => {
    if (e.button) return;
    e.preventDefault();
    letGoOfKeys();
    t = setTimeout(() => {
      t = 0;
      copyTo(i);
    }, 450);
  };
  b.onpointerup = () => {
    if (t) {
      off();
      scene(i);
    }
  };
  b.onpointercancel = b.onpointerleave = off;
  b.onclick = e => {
    if (!e.detail) scene(i);
  };
  b.oncontextmenu = e => e.preventDefault();
});
slider("tempo", v => setBeat({ tempo: v }));
slider("swing", v => setBeat({ swing: v / 100 }));
for (const f of ["root", "scale"]) menu(f, () => setKey(+select("root").value, select("scale").value));
$("saver").onsubmit = e => {
  e.preventDefault();
  $("name").blur();
  saveAs();
};
$("name").oninput = shelves;
button($("new"), () =>
  openSet(
    { scenes: [{ pattern: applyPreset("Blank Canvas"), preset: "Blank Canvas" }, null, null, null], cur: 0, name: "" },
    "A blank loop. Undo goes back to what you had.",
  ),
);
$("link").onclick = copyLink;
$("wav").onclick = saveWav;
$("midi").onclick = saveMidi;
button($("spread"), spreadOut);
all("button", $("orders")).forEach(b => button(b, () => setArp({ order: b.dataset.o })));
button($("latch"), () => setArp({ latch: !arp.latch }));
for (const f of ["rate", "octaves", "chord"]) menu(f, v => setArp({ [f]: +v }));
slider("length", v => setArp({ length: v / 100 }));
all("button", $("moods")).forEach(b => {
  b.onclick = () => {
    choose(+b.dataset.k!);
    b.blur();
    if (cv.getBoundingClientRect().bottom < innerHeight * 0.4)
      scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
  };
});
all("[data-do]").forEach(b => button(b, DO[b.dataset.do!]!, true));
all("button", $("keys")).forEach(b => {
  const i = +b.dataset.i!;
  b.onpointerdown = e => {
    if (e.button) return;
    e.preventDefault();
    letGoOfKeys();
    try {
      b.setPointerCapture(e.pointerId);
    } catch {}
    press("p" + e.pointerId, i);
  };
  b.onpointerup = b.onpointercancel = e => release("p" + e.pointerId);
  b.onclick = e => {
    if (!e.detail) key(i);
  };
  b.oncontextmenu = e => e.preventDefault();
});

all("button", $("modes")).forEach(b =>
  button(b, () =>
    changeVoice("mode" + b.dataset.m, () => {
      p.synthMode = b.dataset.m as SynthMode;
    }),
  ),
);
button($("rec"), record);
button($("undo"), undo);
$("play").onclick = e => {
  toggle();
  if (e.detail) $("play").blur();
};
menu("preset", load);
all("button", $("prints")).forEach(b =>
  button(b, () => {
    mark("print");
    const n = +b.dataset.p!;
    p.print = n === screenOf(preset) ? -1 : n;
    refresh();
  }),
);
for (let i = -1; i < 5; i++) slider("m" + i, v => setKnob(i, v / 100));
VOICE.forEach((_, i) => {
  slider("v" + i, v =>
    changeVoice(i, () => {
      p.voice = p.voice.map((was, j) => (j === i ? v / 100 : was));
    }),
  );
});
all<HTMLInputElement>("input[type=range]").forEach(q => {
  q.onpointerup = () => q.blur();
});
const KEYS: Record<string, string> = {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "more",
    ArrowDown: "fewer",
    NumpadAdd: "louder",
    Equal: "louder",
    NumpadSubtract: "quieter",
    Minus: "quieter",
    KeyZ: "oct0",
    KeyX: "oct1",
    KeyM: "mood",
    KeyE: "scope",
    KeyL: "latch",
    BracketLeft: "smaller",
    BracketRight: "bigger",
    Backspace: "clear",
    Delete: "clear",
    NumpadDecimal: "clear",
    KeyQ: "mute",
    Comma: "thinner",
    Period: "thicker",
    KeyP: "roll",
    NumpadMultiply: "mood",
    NumpadDivide: "moodBack",
  },
  SHIFT: Record<string, string> = { KeyP: "rollAll", ArrowLeft: "shorter", ArrowRight: "longer", ArrowUp: "up", ArrowDown: "down" };
let repeated = 0;
addEventListener("keydown", e => {
  const { tagName, type } = e.target as HTMLInputElement;
  if (tagName === "SELECT" || type === "text") return;
  if (e.altKey && /^Digit[1-4]$/.test(e.code)) {
    e.preventDefault();
    if (!e.repeat) scene(+e.code.at(-1)! - 1);
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.code === "KeyZ") {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const n = /^(Numpad|Digit)[1-9]$/.test(e.code) ? +e.code.at(-1)! : 0,
    l = /^Key/.test(e.code) ? KEYBED.indexOf(e.code[3]!) : -1,
    act = (e.shiftKey && SHIFT[e.code]) || KEYS[e.code];
  if (e.code.startsWith("Arrow") && tagName === "INPUT") return;
  if (e.code === "Space" && tagName === "BUTTON") return;
  if (n) {
    if (!e.repeat) e.shiftKey ? mute(n - 1) : pad(n - 1);
  } else if (l >= 0) {
    if (!e.repeat) press("k" + l, l);
  } else if (act) {
    if (e.repeat && (!/^(Arrow|Numpad[AS]|Equal|Minus)/.test(e.code) || e.timeStamp - repeated < 90)) return e.preventDefault();
    repeated = e.timeStamp;
    DO[act]!();
  } else if (e.repeat) return;
  else if (e.code === "Space" || e.code === "NumpadEnter") toggle();
  else if (e.code === "KeyR" || e.code === "Numpad0") record();
  else if (e.code === "KeyU") undo();
  else return;
  e.preventDefault();
});
addEventListener("keyup", e => {
  const l = /^Key/.test(e.code) ? KEYBED.indexOf(e.code[3]!) : -1;
  if (l >= 0) release("k" + l);
});
addEventListener("blur", () => {
  for (const id of [...down.keys()]) if (id[0] !== "L") down.delete(id);
});
// On a phone, leaving the page stops the sound. Elsewhere it plays on in a background tab
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  if (on && TOUCH) stop();
  keep();
});
addEventListener("pagehide", keep);
addEventListener("hashchange", openLink);
engine.onStateChange = state => {
  if (on && state !== "running") stop();
}; // a phone call, or the browser taking the sound away
/** Open what was here last time, or the first preset. */
let booted = false;
function boot() {
  const kept = loadWork<View, SmallStep>();
  let set: LoopSet | null = null;
  try {
    set = kept && unpackSet(kept.now);
    scenes = set ? openScenes(set, kept?.past) : scenes;
  } catch {
    set = null;
  }
  try {
    if (set)
      shelved = (kept?.shelf ?? []).map(text => {
        const was = unpackSet(text);
        return { scenes: openScenes(was), cur: was.cur, name: was.name };
      });
  } catch {
    /* only the way back is lost */
  }
  if (!set) scenes = [openScene(applyPreset("Bosch Hellscape"), "Bosch Hellscape"), null, null, null];
  setName = set?.name ?? "";
  input("name").value = setName;
  const was = kept?.view?.arp;
  if (was)
    Object.assign(arp, {
      order: ORDERS.includes(was.order) ? was.order : "Off",
      rate: RATES[was.rate] ? was.rate : 3,
      octaves: clamp(Math.round(was.octaves) || 1, 1, 3),
      chord: clamp(Math.round(was.chord) || 1, 1, 4),
      length: clamp(was.length || 0.6, 0.1, 1.8),
    });
  const sel0 = kept?.view?.sel ?? 0;
  bringOut(set?.cur ?? 0);
  choose(Number.isInteger(sel0) ? clamp(sel0, 0, 13) : 0);
  tab(open);
  shelves();
  lastKept = JSON.stringify(work());
  booted = true;
  openLink();
}
boot();
requestAnimationFrame(frame);
