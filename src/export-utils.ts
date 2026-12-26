import type { PatternState } from "./types";
import { DRUM_VOICES } from "./types";
import { AudioEngine } from "./audio-engine";
import { TAPE_SECONDS } from "./mood-rack";
import { seededRandom } from "./helpers";
import { heldSteps } from "./rings";
import { exportSteps, scheduleStep, stepSeconds, swingFraction } from "./schedule";

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

// ──────────────────────────────────────────────
// WAV encoding from raw PCM Float32 samples
// ──────────────────────────────────────────────

/** Encode interleaved Float32 PCM samples into a 16-bit WAV Blob. */
export function encodeWav(
  samples: Float32Array,
  sampleRate: number,
  numChannels: number,
): Blob {
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = samples.length * bytesPerSample;
  const headerSize = 44;
  const buffer = new ArrayBuffer(headerSize + dataByteLength);
  const view = new DataView(buffer);

  // RIFF header
  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true); // file size - 8
  writeString(view, 8, "WAVE");

  // fmt sub-chunk
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true); // sub-chunk size (PCM = 16)
  view.setUint16(20, 1, true); // audio format (1 = PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true); // byte rate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data sub-chunk
  writeString(view, 36, "data");
  view.setUint32(40, dataByteLength, true);

  // Convert Float32 [-1, 1] to Int16
  let offset = headerSize;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    const int16 = s < 0 ? s * 0x8000 : s * 0x7FFF;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  console.log(`WAV encoded: ${samples.length} samples, ${numChannels}ch, ${sampleRate}Hz, ${buffer.byteLength} bytes`);
  return new Blob([buffer], { type: "audio/wav" });
}

// ──────────────────────────────────────────────
// Audio export (one loop), rendered offline
// ──────────────────────────────────────────────

const EXPORT_RATE = 44100;
const TAIL_SECONDS = 10; // longest reverb and echo tail worth keeping
const LEAD_FRAMES = 4410; // room for hits that drift ahead of the first beat
// How late the engine's output is: two compressors looking 6ms ahead, and the tape path
const LATENCY_FRAMES = 2 * Math.floor(0.006 * EXPORT_RATE) + Math.floor(TAPE_SECONDS * EXPORT_RATE);

const JOIN_FRAMES = Math.round(0.005 * EXPORT_RATE);

/** Cut `length` samples from `start`, blending the last few into what came just before `start`.
 *  Playing the result on repeat then runs from its end into its beginning without a tick. */
export function cutLoop(source: Float32Array, start: number, length: number): Float32Array {
  const loop = source.slice(start, start + length);
  for (let i = 1; i <= JOIN_FRAMES; i++) {
    const blend = 1 - (i - 1) / JOIN_FRAMES;
    loop[length - i] = loop[length - i]! * (1 - blend) + source[start - i]! * blend;
  }
  return loop;
}

/**
 * Render exactly one loop: until every ring is back where it started. It first plays the end of
 * the loop until the reverb and echo have settled, so that tail is already ringing at the start
 * and the file joins to itself. `loops` keeps more than one pass. With `reroll` they are not
 * identical: every bar rolls its own glitches, as live playback does.
 */
export async function renderLoop(pattern: PatternState, loops = 1, reroll = false): Promise<{ samples: Float32Array; sampleRate: number }> {
  const stepLength = stepSeconds(pattern);
  const steps = exportSteps(pattern);
  const loopFrames = Math.round(steps * stepLength * EXPORT_RATE);
  const { stepsPerBar } = pattern;
  const barLength = stepsPerBar * stepLength;
  const settlingBars = Math.ceil(TAIL_SECONDS / barLength); // the end of the loop, played before it starts
  const firstBeat = LEAD_FRAMES / EXPORT_RATE + settlingBars * barLength;
  const start = Math.round(firstBeat * EXPORT_RATE) + LATENCY_FRAMES;
  const keptFrames = loops * loopFrames;

  const ctx = new OfflineAudioContext(2, start + keptFrames, EXPORT_RATE);
  const engine = new AudioEngine();
  await engine.init(ctx);
  engine.setLoop(loopFrames / EXPORT_RATE);
  engine.updateSurrealParams(pattern.surreal);
  engine.setMasterVolume(pattern.masterVolume);

  // Every bar rolls its dice from its own seed, so it glitches the same way each time the loop comes round
  const seed = 1 + Math.floor(Math.random() * 2147000000);
  const bars = steps / stepsPerBar;
  // One bar more than we keep: a hit on beat one can drift back across the join
  const scheduleBar = (bar: number) => {
    const pass = Math.floor(bar / bars);
    const barInLoop = bar - pass * bars;
    engine.random = seededRandom(1 + (seed + (reroll ? bar + settlingBars : barInLoop) * 7919) % 2147483646);
    const barStart = firstBeat + (pass * loopFrames) / EXPORT_RATE + barInLoop * barLength;
    for (let step = 0; step < stepsPerBar; step++) {
      scheduleStep(engine, pattern, barInLoop * stepsPerBar + step, barStart + (step + swingFraction(pattern, step)) * stepLength);
    }
  };
  for (let bar = -settlingBars; bar <= loops * bars; bar++) {
    // Pause a bar ahead to add each bar. Adding them all at the start makes a long loop many times slower
    // to render, because every waiting note costs time. Browsers without this pause get them all at once.
    const pauseAt = firstBeat + (bar - 1) * barLength;
    if (pauseAt <= 0 || typeof ctx.suspend !== "function") scheduleBar(bar);
    else void ctx.suspend(pauseAt).then(() => { scheduleBar(bar); void ctx.resume(); });
  }

  const rendered = await ctx.startRendering();
  const left = cutLoop(rendered.getChannelData(0), start, keptFrames);
  const right = cutLoop(rendered.getChannelData(1), start, keptFrames);
  const samples = new Float32Array(keptFrames * 2);
  for (let i = 0; i < keptFrames; i++) {
    samples[i * 2] = left[i]!;
    samples[i * 2 + 1] = right[i]!;
  }
  return { samples, sampleRate: EXPORT_RATE };
}

/** Render one loop to a WAV file. */
export async function exportWav(pattern: PatternState): Promise<Blob> {
  const { samples, sampleRate } = await renderLoop(pattern);
  return encodeWav(samples, sampleRate, 2);
}

// ──────────────────────────────────────────────
// MIDI file generation
// ──────────────────────────────────────────────

// General MIDI drum map (channel 10)
const DRUM_MIDI_MAP: Record<string, number> = {
  kick: 36,    // Bass Drum 1
  snare: 38,   // Acoustic Snare
  hihat: 42,   // Closed Hi-Hat
  clap: 39,    // Hand Clap
  tom: 45,     // Low Tom
  rim: 37,     // Side Stick
  cymbal: 49,  // Crash Cymbal 1
  perc: 56,    // Cowbell
};

export function exportMidi(pattern: PatternState): Blob {
  const ticksPerQuarter = 480;
  const ticksPerStep = ticksPerQuarter / 4; // 16th notes

  const headerChunk = buildMidiHeader(3); // Format 1, 3 tracks (conductor + drums + melody)
  const conductorTrack = buildConductorTrack(pattern);
  const drumTrack = buildDrumTrack(pattern, ticksPerStep);
  const melodyTrack = buildMelodyTrack(pattern, ticksPerStep);

  const parts = [headerChunk, conductorTrack, drumTrack, melodyTrack];
  const totalLength = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }

  return new Blob([result], { type: "audio/midi" });
}

function buildMidiHeader(numTracks: number): ArrayBuffer {
  const buf = new ArrayBuffer(14);
  const view = new DataView(buf);
  // "MThd"
  writeString(view, 0, "MThd");
  view.setUint32(4, 6); // chunk length
  view.setUint16(8, 1); // format 1 (multi-track)
  view.setUint16(10, numTracks);
  view.setUint16(12, 480); // ticks per quarter note
  return buf;
}

function buildConductorTrack(pattern: PatternState): ArrayBuffer {
  const events: number[] = [];

  // Track name
  addMetaEvent(events, 0, 0x03, stringToBytes("Symphonia"));

  // Tempo
  const microsecondsPerBeat = Math.round(60000000 / pattern.tempo);
  addMetaEvent(events, 0, 0x51, [
    (microsecondsPerBeat >> 16) & 0xFF,
    (microsecondsPerBeat >> 8) & 0xFF,
    microsecondsPerBeat & 0xFF,
  ]);

  // Time signature: 4/4
  addMetaEvent(events, 0, 0x58, [4, 2, 24, 8]);

  // End of track
  addMetaEvent(events, 0, 0x2F, []);

  return wrapTrackChunk(events);
}

/** Tick a step starts on, with the same swing as playback. */
function swungTick(pattern: PatternState, step: number, ticksPerStep: number): number {
  return Math.round((step + swingFraction(pattern, step)) * ticksPerStep);
}

/** Close a track at the end of the loop, so it loops at the right length in a DAW. */
function endTrack(events: number[], pattern: PatternState, currentTick: number, ticksPerStep: number) {
  addMetaEvent(events, Math.max(0, exportSteps(pattern) * ticksPerStep - currentTick), 0x2F, []);
}

function buildDrumTrack(pattern: PatternState, ticksPerStep: number): ArrayBuffer {
  const events: number[] = [];

  // Track name
  addMetaEvent(events, 0, 0x03, stringToBytes("Drums"));

  // Collect all drum events
  const drumEvents: { tick: number; note: number; velocity: number }[] = [];

  for (let t = 0; t < pattern.drumTracks.length; t++) {
    const track = pattern.drumTracks[t];
    if (!track || track.muted) continue;
    const voice = DRUM_VOICES[t];
    if (!voice) continue;
    const midiNote = DRUM_MIDI_MAP[voice.voice] ?? 36;

    // Each ring repeats at its own length until they all meet again
    for (let s = 0; s < exportSteps(pattern); s++) {
      const step = track.steps[s % track.steps.length];
      if (!step || !step.active) continue;
      const velocity = Math.round(step.velocity * (step.accent ? 127 : 100));
      drumEvents.push({
        tick: swungTick(pattern, s, ticksPerStep),
        note: midiNote,
        velocity: Math.min(127, velocity),
      });
    }
  }

  // Sort by tick
  drumEvents.sort((a, b) => a.tick - b.tick);

  // Flatten to on/off pairs so simultaneous hits don't corrupt timing
  const flatEvents: { tick: number; type: "on" | "off"; note: number; velocity: number }[] = [];
  for (const ev of drumEvents) {
    flatEvents.push({ tick: ev.tick, type: "on", note: ev.note, velocity: ev.velocity });
    flatEvents.push({ tick: ev.tick + Math.round(ticksPerStep * 0.5), type: "off", note: ev.note, velocity: 0 });
  }

  // Sort: offs before ons at same tick, then by tick
  flatEvents.sort((a, b) => {
    if (a.tick !== b.tick) return a.tick - b.tick;
    if (a.type === "off" && b.type === "on") return -1;
    if (a.type === "on" && b.type === "off") return 1;
    return 0;
  });

  let currentTick = 0;
  for (const ev of flatEvents) {
    const delta = ev.tick - currentTick;
    addVarLen(events, delta);
    if (ev.type === "on") {
      events.push(0x99, ev.note, ev.velocity); // channel 10
    } else {
      events.push(0x89, ev.note, 0); // note off
    }
    currentTick = ev.tick;
  }

  endTrack(events, pattern, currentTick, ticksPerStep);

  return wrapTrackChunk(events);
}

function buildMelodyTrack(pattern: PatternState, ticksPerStep: number): ArrayBuffer {
  const events: number[] = [];
  const track = pattern.melodyTrack;

  // Track name
  addMetaEvent(events, 0, 0x03, stringToBytes("Melody"));

  // Program change: Synth Lead (GM program 81 = Lead 1 Square)
  addVarLen(events, 0);
  events.push(0xC0, 80); // channel 1, program 80 (0-indexed)

  if (track.muted) {
    endTrack(events, pattern, 0, ticksPerStep);
    return wrapTrackChunk(events);
  }

  // Collect note events with proper durations (handle ties)
  const noteEvents: { tick: number; notes: number[]; velocity: number; duration: number }[] = [];

  for (let s = 0; s < exportSteps(pattern); s++) {
    const step = track.steps[s % track.steps.length];
    if (!step || !step.active || step.tie) continue;
    if (step.notes.length === 0) continue;

    const duration = heldSteps(track.steps, s % track.steps.length);

    // Calculate swung start and end ticks for accurate duration
    // Cap at the loop's end so looping MIDI doesn't overshoot
    const loopEndTick = exportSteps(pattern) * ticksPerStep;
    const startTick = swungTick(pattern, s, ticksPerStep);
    const rawEndTick = swungTick(pattern, s + duration, ticksPerStep);
    const endTick = Math.min(rawEndTick, loopEndTick);

    noteEvents.push({
      tick: startTick,
      notes: step.notes,
      velocity: Math.min(127, Math.round(step.velocity * 127)),
      duration: endTick - startTick,
    });
  }

  // Write events sorted by time — need to handle simultaneous note-offs and note-ons
  // Build a flat list of on/off events
  const flatEvents: { tick: number; type: "on" | "off"; note: number; velocity: number }[] = [];

  for (const ne of noteEvents) {
    for (const note of ne.notes) {
      flatEvents.push({ tick: ne.tick, type: "on", note, velocity: ne.velocity });
      flatEvents.push({ tick: ne.tick + ne.duration, type: "off", note, velocity: 0 });
    }
  }

  // Sort: offs before ons at same tick, then by tick
  flatEvents.sort((a, b) => {
    if (a.tick !== b.tick) return a.tick - b.tick;
    if (a.type === "off" && b.type === "on") return -1;
    if (a.type === "on" && b.type === "off") return 1;
    return 0;
  });

  let currentTick = 0;
  for (const ev of flatEvents) {
    const delta = ev.tick - currentTick;
    addVarLen(events, delta);
    if (ev.type === "on") {
      events.push(0x90, ev.note, ev.velocity); // note on channel 1
    } else {
      events.push(0x80, ev.note, 0); // note off channel 1
    }
    currentTick = ev.tick;
  }

  endTrack(events, pattern, currentTick, ticksPerStep);

  return wrapTrackChunk(events);
}

// ── MIDI helpers ──

function addVarLen(events: number[], value: number) {
  if (value < 0) value = 0;
  const bytes: number[] = [];
  bytes.push(value & 0x7F);
  let v = value >> 7;
  while (v > 0) {
    bytes.push((v & 0x7F) | 0x80);
    v >>= 7;
  }
  bytes.reverse();
  events.push(...bytes);
}

function addMetaEvent(events: number[], delta: number, type: number, data: number[]) {
  addVarLen(events, delta);
  events.push(0xFF, type);
  addVarLen(events, data.length);
  events.push(...data);
}

function stringToBytes(str: string): number[] {
  return Array.from(str).map(c => c.charCodeAt(0));
}

function wrapTrackChunk(events: number[]): ArrayBuffer {
  const buf = new ArrayBuffer(8 + events.length);
  const view = new DataView(buf);
  writeString(view, 0, "MTrk");
  view.setUint32(4, events.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < events.length; i++) {
    bytes[8 + i] = events[i]!;
  }
  return buf;
}

// ──────────────────────────────────────────────
// Download helper
// ──────────────────────────────────────────────

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Delay revocation so the browser has time to start the download
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
