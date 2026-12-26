// Run with: npm test (or bun run test)
import test from "node:test";
import assert from "node:assert/strict";
import { PRESETS, applyPreset } from "../src/presets";
import { exportSteps, loopSteps, scheduleStep, stepSeconds, swingFraction, windAt } from "../src/schedule";
import { changeRing, countSounds, doubleRing, evenPlaces, resizeRing, spreadRing, tiedTo, turnRing } from "../src/rings";
import { decodePatternFromHash, encodePatternToHash } from "../src/url-sharing";
import { directorValue, moveDirector } from "../src/director";
import { transposeInScale } from "../src/helpers";
import { cutLoop, exportMidi } from "../src/export-utils";
import { SCALES } from "../src/types";
import { loadSession, saveSession } from "../src/session";

const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
const moods = (v) => ({ grotesqueness: v, institutionalDecay: v, digitalCorruption: v, visceralTension: v, cosmicDread: v });

test("120 BPM is 2 seconds a bar at any swing, and swing only delays off-steps", () => {
  for (const swing of [0, 0.5, 1]) {
    for (const visceralTension of [0, 1]) {
      const p = { ...applyPreset("Blank Canvas"), tempo: 120, swing };
      p.surreal = { ...p.surreal, visceralTension };
      near(exportSteps(p) * stepSeconds(p), 2);
      const times = Array.from({ length: 16 }, (_, i) => (i + swingFraction(p, i)) * stepSeconds(p));
      times.forEach((t, i) => i % 2 === 0 ? near(t, i * 0.125) : assert.ok(t >= i * 0.125 && t < (i + 1) * 0.125));
    }
  }
});

test("a slid note glides to the next note, a plain one doesn't", () => {
  const p = { ...applyPreset("Blank Canvas"), surreal: moods(0) };
  p.melodyTrack.steps[0] = { active: true, notes: [60], velocity: 1, slide: true, tie: false };
  p.melodyTrack.steps[1] = { active: true, notes: [], velocity: 1, slide: false, tie: true };
  p.melodyTrack.steps[4] = { active: true, notes: [69], velocity: 1, slide: false, tie: false };
  const calls = [];
  const engine = { random: Math.random, playStep() {}, playDrum() {}, playNotes: (...args) => calls.push(args) };
  for (let i = 0; i < 16; i++) scheduleStep(engine, p, i, i);
  assert.equal(calls.length, 2);
  near(calls[0][1], stepSeconds(p) * 2 * 0.9);
  assert.deepEqual(calls[0][3], [440]);
  assert.equal(calls[1][3], null);
});

test("every note and hit has a usable time and length, whatever the moods and the dice", () => {
  const levels = [0, 0.3, 0.7, 1];
  for (const { name } of PRESETS) for (const v of levels) for (let roll = 0; roll < 20; roll++) {
    const p = { ...applyPreset(name), surreal: moods(v) };
    let step = 0;
    const engine = {
      random: Math.random,
      playStep(...args) { assert.ok(args.every(Number.isFinite)); },
      playDrum(voice, velocity, accent, time) { assert.ok(velocity > 0 && velocity <= 1 && time >= step - 0.01, `${name} ${v}`); },
      playNotes(notes, duration, velocity, glide, time) { assert.ok(notes.every(n => n > 0) && duration > 0.01 && velocity > 0 && time >= step, `${name} ${v} ${duration}`); },
    };
    for (step = 0; step < 16; step++) scheduleStep(engine, p, step, step);
  }
});

test("Tension winds up the same way every bar, starts earlier the higher it is, and lets go on beat one", () => {
  const p = { ...applyPreset("Bosch Hellscape"), surreal: { ...moods(0), visceralTension: 0.8 } };
  const bar = () => {
    const calls = [];
    const log = (...args) => calls.push(JSON.stringify(args));
    for (let i = 0; i < 16; i++) scheduleStep({ random: Math.random, playStep: log, playDrum: log, playNotes: log }, p, i, i);
    return calls;
  };
  assert.deepEqual(bar(), bar());
  const starts = [0.1, 0.4, 0.7, 1].map(n => Array.from({ length: 16 }, (_, i) => windAt(i / 15, n)).findIndex(w => w > 0));
  assert.deepEqual([...starts].sort((a, b) => b - a), starts);
  for (const n of [0, 0.1, 0.5, 1]) { assert.equal(windAt(0, n), 0); near(windAt(1, n), n ? 1 : 0); }
});

test("moving one Director slider leaves the other moods alone", () => {
  const base = moods(0.2);
  const shaped = { ...moods(0.2), cosmicDread: 0.9 };
  const moved = moveDirector("mood", 1, shaped, base);
  assert.equal(moved.cosmicDread, 0.9);
  assert.notEqual(moved.grotesqueness, 0.2);
});

test("a Director slider shows the value it was set to, and 0 means the preset", () => {
  for (const { name } of PRESETS) {
    const base = applyPreset(name).surreal;
    for (const axis of ["mood", "fidelity", "space", "stability", "intensity"]) {
      near(directorValue(axis, base, base), 0);
      for (const v of [-1, -0.4, 0, 0.6, 1]) {
        const moved = moveDirector(axis, v, base, base);
        const shown = directorValue(axis, moved, base);
        if (JSON.stringify(moved) !== JSON.stringify(base)) near(shown, v, 1e-6);
      }
    }
  }
});

test("dragging a chord keeps its shape and dragging back restores it", () => {
  const scale = SCALES.minor;
  const chord = [60, 63, 67];
  const up = transposeInScale(chord, 62, 60, scale);
  assert.deepEqual(up, [62, 65, 68]);
  assert.deepEqual(transposeInScale(up, 60, 60, scale), chord);
  assert.deepEqual(transposeInScale([48, 49], 60, 60, scale), [60, 61]);
});

test("a cut loop runs from its end into its start, even if the sound doesn't repeat", () => {
  const wave = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i * 0.05));
  const loop = cutLoop(wave, 1000, 3300);
  assert.equal(loop.length, 3300);
  assert.equal(loop[3299], wave[999]);
  assert.equal(loop[0], wave[1000]);
  assert.deepEqual(loop.slice(0, 3000), wave.slice(1000, 4000));
  assert.ok(Math.abs(wave[4299] - wave[1000]) > 0.5); // a plain cut would have ticked
  loop.forEach((v, i) => { if (i) assert.ok(Math.abs(v - loop[i - 1]) < 0.06); });
});

/** Every note-on in an exported MIDI file, and how long each track lasts. */
async function readMidi(pattern) {
  const bytes = new Uint8Array(await exportMidi(pattern).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const tracks = [];
  for (let at = 14; at < bytes.length;) {
    const end = at + 8 + view.getUint32(at + 4);
    const notes = [];
    let pos = at + 8, ticks = 0;
    while (pos < end) {
      let delta = 0, b;
      do { b = bytes[pos++]; delta = (delta << 7) | (b & 127); } while (b & 128);
      ticks += delta;
      const status = bytes[pos++];
      if (status === 0xff) { pos++; pos += 1 + bytes[pos]; continue; }
      if (status >> 4 === 9) notes.push({ step: ticks / 120, note: bytes[pos] });
      pos += status >> 4 === 0xc ? 1 : 2;
    }
    tracks.push({ ticks, notes });
    at = end;
  }
  return { drums: tracks[1], melody: tracks[2] };
}

test("MIDI tracks last exactly one bar, muted or not", async () => {
  for (const { name } of PRESETS) for (const muted of [false, true]) {
    const p = applyPreset(name);
    p.melodyTrack = { ...p.melodyTrack, muted };
    const { drums, melody } = await readMidi(p);
    assert.equal(drums.ticks, 1920, name);
    assert.equal(melody.ticks, 1920, name);
  }
});

/** A silent pattern with one drum ring: "x" is a hit, "." a rest. */
const ringOf = (text) => ({ name: "KICK", muted: false, volume: 1, steps: [...text].map((c, i) => ({ active: c === "x", velocity: 0.5 + i / 100, accent: false })) });
const shape = (ring) => ring.steps.map(s => s.active ? "x" : ".").join("");
const withRings = (...texts) => {
  const p = { ...applyPreset("Blank Canvas"), surreal: moods(0) };
  return { ...p, drumTracks: p.drumTracks.map((t, i) => texts[i] ? ringOf(texts[i]) : t) };
};

test("rings of different lengths drift apart and meet again, the same in playback and in MIDI", async () => {
  const p = withRings("x...............", "x..........."); // 16 against 12
  p.drumTracks[2] = { ...ringOf("x....x."), muted: true }; // muted: doesn't make the loop longer
  p.melodyTrack = resizeRing(p.melodyTrack, 5); // silent: nor does this
  assert.equal(loopSteps(p), 48);
  const heard = [];
  let count = 0;
  const engine = { random: Math.random, playStep() {}, playNotes() {}, playDrum: (voice) => heard.push(`${voice} ${count}`) };
  for (; count < 48; count++) scheduleStep(engine, p, count, count);
  assert.deepEqual(heard, ["kick 0", "snare 0", "snare 12", "kick 16", "snare 24", "kick 32", "snare 36"]);
  const { drums, melody } = await readMidi(p);
  assert.deepEqual(drums.notes.map(n => `${n.note === 36 ? "kick" : "snare"} ${n.step}`).sort(), [...heard].sort());
  assert.equal(drums.ticks, 48 * 120);
  assert.equal(melody.ticks, 48 * 120);
});

test("a file stops at 32 bars when the rings take longer to meet", () => {
  const p = withRings("x..............", "x............", "x..........");
  assert.equal(loopSteps(p), 16 * 15 * 13 * 11);
  assert.equal(exportSteps(p), 512);
});

test("the moods stay on the bar whatever the rings do", () => {
  const p = withRings("x......");
  p.surreal = { ...moods(0), visceralTension: 0.8 };
  const winds = [];
  const engine = { random: Math.random, playDrum() {}, playNotes() {}, playStep: (time, seconds, step, wind) => winds.push([step, wind]) };
  for (let i = 0; i < 32; i++) scheduleStep(engine, p, i, i);
  assert.deepEqual(winds.slice(0, 16), winds.slice(16));
  assert.deepEqual(winds[16], [0, 0]);
});

test("turning a ring all the way round brings it back, and shortening keeps what it cut", () => {
  const ring = ringOf("x..x..x.");
  assert.equal(shape(turnRing(ring, 1)), ".x..x..x");
  assert.equal(shape(turnRing(ring, -1)), "..x..x.x");
  let turned = ring;
  for (let i = 0; i < 8; i++) turned = turnRing(turned, 1);
  assert.deepEqual(turned, ring);
  const short = resizeRing(ring, 5);
  assert.equal(shape(short), "x..x.");
  assert.deepEqual(resizeRing(short, 8), { ...ring, spare: undefined });
  assert.equal(shape(resizeRing(ring, 10)), "x..x..x...");
  assert.equal(resizeRing(ring, 0).steps.length, 2);
  assert.equal(resizeRing(ring, 99).steps.length, 16);
  assert.equal(shape(doubleRing(ring)), "x..x..x.x..x..x.");
});

test("spreading is as even as it can be, keeps the hits, and leaves an even ring alone", () => {
  assert.equal(shape(spreadRing(ringOf("xxx....."), 60)), "x..x..x.");
  assert.equal(shape(spreadRing(ringOf("xxxx............"), 60)), "x...x...x...x...");
  assert.deepEqual(spreadRing(ringOf(".xx....."), 60).steps.filter(s => s.active).map(s => s.velocity), [0.51, 0.52]);
  for (let length = 2; length <= 16; length++) for (let count = 0; count <= length; count++) {
    const places = evenPlaces(count, length, 3);
    assert.equal(new Set(places).size, count);
    const gaps = places.map((at, i) => (places[(i + 1) % count] - at + length) % length || length);
    if (count) assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1);
    const ring = ringOf(Array.from({ length }, (_, i) => places.includes(i) ? "x" : ".").join(""));
    assert.equal(spreadRing(ring, 60), ring);
    for (const wanted of [0, 1, length]) assert.equal(countSounds(spreadRing(ring, 60, wanted)), wanted);
  }
});

test("spreading and turning a melody keep its tune, and held notes stay held", () => {
  const p = applyPreset("Blank Canvas");
  const steps = p.melodyTrack.steps.slice(0, 8);
  const note = (n, tie = false) => ({ active: true, notes: tie ? [] : [n], velocity: 0.7, slide: false, tie });
  steps[0] = note(60); steps[1] = note(0, true); steps[2] = note(0, true); steps[3] = note(67);
  const ring = { ...p.melodyTrack, steps };
  const tune = (r) => r.steps.map(s => s.tie ? "-" : s.active ? s.notes[0] : ".").join(" ");
  assert.equal(tune(spreadRing(ring, 48)), "60 - - . 67 . . .");
  assert.equal(tune(spreadRing(ring, 48, 4)), "60 - 67 . 60 - 67 .");
  const turned = turnRing(ring, -1); // the held note now starts at the end and carries over
  assert.equal(tune(turned), "- - 67 . . . . 60");
  assert.deepEqual(tiedTo(turned.steps, 1)?.notes, [60]);
  assert.equal(tune(spreadRing({ ...ring, steps: ring.steps.map(() => ({ ...note(0), active: false })) }, 48, 1)), "48 . . . . . . .");
});

test("a link carries every ring's own length, and links made before that still open", () => {
  let p = applyPreset("Bosch Hellscape");
  p = changeRing(p, 1, r => resizeRing(r, 7));
  p = changeRing(p, "melody", r => turnRing(resizeRing(r, 11), 2));
  const opened = decodePatternFromHash(encodePatternToHash(p)).pattern;
  assert.deepEqual(opened.drumTracks.map(t => shape(t)), p.drumTracks.map(t => shape(t)));
  assert.deepEqual(opened.melodyTrack.steps.map(s => [s.active, s.tie, ...s.notes]), p.melodyTrack.steps.map(s => [s.active, s.tie, ...s.notes]));
  assert.equal(changeRing(p, 1, r => r), p);
});

test("a saved session comes back, and a damaged one is ignored", () => {
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  const current = { pattern: applyPreset("Bosch Hellscape"), activePreset: "Bosch Hellscape", canvasName: null, currentPatternId: null, scratchpad: null };
  assert.equal(loadSession(), null);
  saveSession({ current, undo: Array(40).fill(current) });
  assert.deepEqual(loadSession().current, current);
  assert.equal(loadSession().undo.length, 15);
  for (const bad of ["{", "{}", '{"current":{"pattern":{}}}', "null"]) {
    store.symphonia_session = bad;
    assert.equal(loadSession(), null);
  }
});
