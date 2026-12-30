// Run with: npm test (or bun run test)
import test from "node:test";
import assert from "node:assert/strict";
import { PRESETS, applyPreset } from "../src/presets";
import { exportSteps, loopSteps, scheduleStep, stepSeconds, swingFraction } from "../src/schedule";
import { countSounds, evenPlaces, resizeRing, spreadRing, turnRing } from "../src/rings";
import { MOOD_KEYS, follow, moodsOn, windAt } from "../src/moods";
import { diceFor } from "../src/helpers";
import { player } from "../src/player";
import { decodeLink, encodeLink } from "../src/url-sharing";
import { grow, packSet, shrink, unpackSet } from "../src/pattern-text";
import { deleteLoop, keepWork, listLoops, loadWork, saveLoop } from "../src/store";
import { rollDrum, rollEffects, rollMelody } from "../src/dice";
import { cutLoop, exportMidi } from "../src/export-utils";
import oldLinks from "./old-links.json";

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
  p.moodRings[4] = resizeRing(p.moodRings[4], 7); // not placed: nor does this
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
  assert.equal(tune(spreadRing({ ...ring, steps: ring.steps.map(() => ({ ...note(0), active: false })) }, 48, 1)), "48 . . . . . . .");
});

const blankSet = (pattern) => ({ scenes: [{ pattern, preset: "Blank Canvas" }, null, null, null], cur: 0, name: "" });
/** Everything that can be heard on one ring, to the precision that is kept. */
const heardOf = (p) => [...p.drumTracks, p.melodyTrack].map(t => [t.muted, t.volume.toFixed(2), ...t.steps.map(s => s.active ? [Math.round(s.velocity * 15), !!s.accent, !!s.slide, !!s.tie, ...(s.notes ?? [])].join() : ".")].join(" "));

/** A pattern with something unusual everywhere. */
function busyPattern() {
  const p = applyPreset("Bosch Hellscape");
  p.drumTracks[1] = { ...resizeRing(p.drumTracks[1], 7), muted: true };
  p.melodyTrack = resizeRing(p.melodyTrack, 11);
  p.moodRings[2] = { ...resizeRing(p.moodRings[2], 5), placed: true };
  Object.assign(p.moodRings[2].steps[3], { active: true, velocity: 0.6, glitch: 4 });
  p.own[4] = [null, { v: 0.5, a: 0.2 }, null, null, { v: 0, a: 0.35 }];
  p.levels[4] = { v: 0.33, a: 0.8 };
  return { ...p, voice: [0.2, 0.4, 0.6, 0.8, 1], synthMode: "fm", tempo: 210, swing: 0.4, scale: "dorian", rootNote: 41 };
}

test("a pattern written small comes back whole, with the steps a shorter ring put aside", () => {
  const p = busyPattern(), back = grow(JSON.parse(JSON.stringify(shrink(p))));
  assert.deepEqual(shrink(back), shrink(p));
  assert.deepEqual(heardOf(back), heardOf(p));
  assert.deepEqual(heardOf({ ...back, drumTracks: back.drumTracks.map(t => resizeRing(t, 16)) }).slice(0, 8), heardOf({ ...p, drumTracks: p.drumTracks.map(t => resizeRing(t, 16)) }).slice(0, 8));
  const { t, ...before } = shrink(p); // saved before textures could be chosen
  assert.equal(t, -1);
  assert.equal(grow(before).print, -1);
  assert.equal(grow(shrink({ ...p, print: 4 })).print, 4);
  for (const { name } of PRESETS) assert.deepEqual(shrink(grow(shrink(applyPreset(name)))), shrink(applyPreset(name)), name);
});

test("a link carries all four scenes, and nonsense is turned away", async () => {
  const set = { scenes: [{ pattern: busyPattern(), preset: "Bosch Hellscape" }, null, { pattern: applyPreset("VHS Purgatory"), preset: "VHS Purgatory" }, null], cur: 2, name: "Tëst" };
  const link = await encodeLink(set);
  assert.match(link, /^s=[\w-]+$/);
  assert.ok(link.length < 2000, `${link.length} characters`);
  assert.equal(packSet(await decodeLink(`#${link}`)), packSet(set));
  for (const bad of ["", "#", "#s=", "#s=abc", "#p=abc", "#other", `#${link.slice(0, 50)}`]) assert.equal(await decodeLink(bad), null);
});

test("links made by the old Symphonia open with every hit, note, length and setting they had", async () => {
  for (const { hash, pattern } of oldLinks) {
    const { scenes: [{ pattern: opened, preset }] } = await decodeLink(`#p=${encodeURIComponent(hash)}`);
    assert.equal(preset, pattern.preset);
    assert.deepEqual(heardOf(opened), pattern.heard);
    assert.deepEqual([opened.tempo, opened.swing, opened.scale, opened.rootNote, opened.synthMode, ...MOOD_KEYS.map(k => opened.surreal[k])], pattern.settings);
  }
});

const fakeStorage = (kept = {}) => { globalThis.localStorage = { getItem: k => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } }; return kept; };

test("work is kept, loops can be named, saved over and deleted, and damage is ignored", () => {
  const kept = fakeStorage();
  assert.equal(loadWork(), null);
  assert.deepEqual(listLoops(), []);
  const now = packSet(blankSet(busyPattern()));
  assert.ok(keepWork({ now, view: { ring: 3 }, past: [[1], null, null, null] }));
  assert.deepEqual(loadWork(), { now, view: { ring: 3 }, past: [[1], null, null, null] });
  assert.deepEqual(saveLoop("One", now), { saved: true, over: false });
  assert.deepEqual(saveLoop("Two", now), { saved: true, over: false });
  assert.deepEqual(saveLoop("One", "{}"), { saved: true, over: true });
  assert.deepEqual(listLoops().map(l => l.name).sort(), ["One", "Two"]);
  deleteLoop(listLoops().find(l => l.name === "One").id);
  assert.deepEqual(listLoops().map(l => l.name), ["Two"]);
  for (const bad of ["{", "{}", "null", "[]"]) { kept.symphonia_now = bad; assert.equal(loadWork(), null); }
  for (const bad of ["{}", '{"scenes":[]}', '{"scenes":[{}]}', "x"]) assert.throws(() => unpackSet(bad));
});

test("work from the old Symphonia comes over once, and the originals stay where they were", () => {
  const { pattern, data } = oldLinks[0];
  const saved = JSON.stringify([{ id: 5, name: "Old one", preset: "Bosch Hellscape", data: JSON.stringify(data), updatedAt: "2026-03-01T10:00:00.000Z" }, { id: 6, name: "Broken", preset: "", data: "{", updatedAt: "" }]);
  const session = JSON.stringify({ current: { pattern: data, activePreset: "Bosch Hellscape", canvasName: null, currentPatternId: null, scratchpad: oldLinks[1].data }, undo: [] });
  const kept = fakeStorage({ symphonia_patterns: saved, symphonia_session: session });
  const [loop, ...rest] = listLoops();
  assert.equal(rest.length, 0);
  assert.equal(loop.name, "Old one");
  assert.deepEqual(heardOf(unpackSet(loop.data).scenes[0].pattern), pattern.heard);
  const { scenes } = unpackSet(loadWork().now);
  assert.deepEqual(heardOf(scenes[0].pattern), pattern.heard);
  assert.deepEqual(heardOf(scenes[1].pattern), oldLinks[1].pattern.heard);
  deleteLoop(loop.id);
  assert.deepEqual(listLoops(), []); // a deleted one doesn't come back
  assert.equal(kept.symphonia_patterns, saved);
  assert.equal(kept.symphonia_session, session);
});

test("a placed mood acts only on its steps, and a ring's own amount follows the slider for all", () => {
  const p = { ...applyPreset("Blank Canvas"), surreal: { ...moods(0), cosmicDread: 0.8 } };
  p.moodRings[4].placed = true;
  Object.assign(p.moodRings[4].steps[6], { active: true, velocity: 0.5 });
  assert.equal(moodsOn(p, 6).surreal.cosmicDread, 0.4);
  assert.equal(moodsOn(p, 7).surreal.cosmicDread, 0);
  p.own[2] = [null, null, null, null, { v: 0.2, a: 0.8 }];
  assert.equal(moodsOn(p, 6, 2).surreal.cosmicDread, 0.1);
  const own = { v: 0.3, a: 0.6 };
  for (const [all, expected] of [[0.6, 0.3], [0.3, 0.15], [0, 0], [1, 1]]) near(follow(own, all), expected);
  assert.equal(follow({ v: 0, a: 0.5 }, 1), 0);
});

test("a glitch placed on a step always happens there, and the loop is as long as the moods' rings need", () => {
  const p = withRings("x...............");
  p.surreal = { ...moods(0), digitalCorruption: 1 };
  p.moodRings[2] = resizeRing(p.moodRings[2], 12);
  p.moodRings[2].placed = true;
  Object.assign(p.moodRings[2].steps[0], { active: true, velocity: 1, glitch: 1 });
  assert.equal(loopSteps(p), 48);
  const hits = [];
  let count = 0;
  const engine = { random: Math.random, playStep() {}, playNotes() {}, playDrum: () => hits.push(count) };
  for (; count < 48; count++) scheduleStep(engine, p, count, count);
  assert.equal(hits.filter(n => n === 0).length, 3);
  assert.equal(hits.filter(n => n === 16).length, 1);
});

test("the same dice every time: a bar repeats exactly, and changing one ring leaves the rest alone", () => {
  const play = (p, only) => {
    const calls = [];
    const fake = { random: Math.random, playStep() {}, placeMoods() {}, useRing() {}, playNotes() {}, playDrum(voice, ...rest) { calls.push([voice, ...rest, this.random()].join()); } };
    const step = player(fake, { only });
    for (let i = 0; i < 32; i++) step(p, i, (i % 16) / 8 + 1);
    return calls;
  };
  const p = { ...applyPreset("Bosch Hellscape"), surreal: moods(0.7) };
  const calls = play(p);
  assert.ok(calls.length > 40);
  assert.deepEqual(calls.slice(0, calls.length / 2), calls.slice(calls.length / 2));
  // Corrupt can play the wrong drum, so without it each voice belongs to one ring
  const plain = { ...p, surreal: { ...moods(0.7), digitalCorruption: 0 } };
  const changed = { ...plain, drumTracks: plain.drumTracks.map((t, i) => i === 0 ? turnRing(t, 3) : t) };
  const rest = list => list.filter(c => !c.startsWith("kick"));
  assert.deepEqual(rest(play(changed)), rest(play(plain)));
  assert.deepEqual(play(plain, 1), play(plain).filter(c => c.startsWith("snare")));
});

test("the dice are fair: steps and rings don't roll alike, and a mood does about as much in one bar as it does on average", () => {
  const first = (roll, ring) => diceFor(929, 1, roll, ring)();
  const rolls = [];
  for (let roll = 0; roll < 16; roll++) for (let ring = 0; ring < 9; ring++) rolls.push(first(roll, ring));
  for (const share of [0.25, 0.5, 0.75]) near(rolls.filter(v => v < share).length / rolls.length, share, 0.12);
  const apart = (a, b) => { let sum = 0; for (let i = 0; i < 4000; i++) sum += Math.abs(first(...a(i)) - first(...b(i))); return sum / 4000; };
  near(apart(i => [i, 0], i => [i + 1, 0]), 1 / 3, 0.02); // two rolls that have nothing to do with each other are a third apart
  near(apart(i => [i, 0], i => [i, 1]), 1 / 3, 0.02);

  const sounds = (p, bars, reroll) => {
    let n = 0;
    const fake = { random: Math.random, playStep() {}, placeMoods() {}, useRing() {}, playNotes() {}, playDrum() { n++; } };
    const step = player(fake, { reroll, heard: () => n++ });
    for (let i = 0; i < bars * 16; i++) step(p, i, 1 + i / 8);
    return n / bars;
  };
  for (const { name } of PRESETS.filter(p => p.name !== "Blank Canvas")) {
    for (const mood of ["grotesqueness", "digitalCorruption"]) for (const v of [0.3, 0.6, 1]) {
      const p = { ...applyPreset(name), surreal: { ...moods(0), [mood]: v } };
      const usual = sounds(p, 200, 0);
      near(sounds(p, 1) / usual, 1, 0.25);
    }
  }
});

test("randomizing always leaves a pattern that can be played and kept", () => {
  for (let roll = 0; roll < 200; roll++) {
    const p = busyPattern(), feel = { busy: roll / 200, odd: 0.4 };
    p.drumTracks.forEach((t, k) => rollDrum(t, k, feel, k === 0));
    rollMelody(p, 48);
    rollEffects(p, () => 1);
    assert.ok(countSounds(p.drumTracks[0]) > 0);
    assert.ok(p.melodyTrack.steps.every(s => !s.active || s.notes.every(n => n > 24 && n < 100)));
    assert.deepEqual(shrink(grow(shrink(p))), shrink(p));
  }
});
