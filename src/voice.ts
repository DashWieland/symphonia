import type { AudioEngine } from "./audio-engine";
import type { SynthMode } from "./types";

// The melody's voice: five settings on top of what the moods do to it.
// Bright and Sustain start in the middle, the rest at nothing.
export const VOICE = ["Bright", "Bite", "Sustain", "Soft", "Thick"] as const;
export const PLAIN_VOICE: readonly number[] = [0.5, 0, 0.5, 0, 0];

type PlayNotes = AudioEngine["playNotes"];
type Chain = { drive: WaveShaperNode; shelf: BiquadFilterNode; dull: BiquadFilterNode; melody: AudioNode };

const drives = new Map<number, Float32Array<ArrayBuffer>>();
/** Overdrive that leaves the loudness roughly where it was. */
function driveCurve(bite: number) {
  const key = Math.round(bite * 50);
  let curve = drives.get(key);
  if (!curve) {
    const gain = 0.2 + bite * bite * 16;
    curve = Float32Array.from({ length: 1025 }, (_, i) => (Math.tanh((i / 512 - 1) * gain) * 0.3) / Math.tanh(0.3 * gain));
    drives.set(key, curve);
  }
  return curve;
}

/** Wrap an engine's playNotes so each note is played with the voice's settings. */
export function voiced(engine: AudioEngine, play: PlayNotes, voice: () => readonly number[]): PlayNotes {
  const chains = new Map<object, Chain>(); // one for each rack a melody has played through

  return (hz, seconds, level, glide, time, mode: SynthMode = "subtractive") => {
    const { ctx, rack, synthParams: params } = engine;
    if (!ctx || !rack) return;
    const [bright, bite, sustain, soft, thick] = voice() as [number, number, number, number, number];
    const brighter = Math.max(0, bright * 2 - 1);
    const duller = Math.max(0, 1 - bright * 2);
    const fm = mode === "fm";
    const pluck = mode === "pluck";

    let chain = chains.get(rack);
    if (!chain) {
      const drive = ctx.createWaveShaper();
      const dull = ctx.createBiquadFilter();
      dull.type = "lowpass";
      dull.Q.value = 0.3;
      const shelf = ctx.createBiquadFilter();
      shelf.type = "highshelf";
      shelf.frequency.value = 900;
      drive.connect(dull).connect(shelf).connect(rack.melody);
      chain = { drive, shelf, dull, melody: rack.melody };
      chains.set(rack, chain);
    }
    chain.drive.curve = driveCurve(bite);
    chain.shelf.gain.value = brighter * 15;
    chain.dull.frequency.value = 14000 * 2 ** (-duller * 5.6);

    rack.melody = chain.drive;
    engine.synthParams = {
      ...params,
      waveformMix: params.waveformMix + (1 - params.waveformMix) * Math.max(bite, fm ? brighter * 0.5 : 0) - (fm ? duller * 0.12 : 0),
      resonance: params.resonance + bite * 3,
      filterCutoff: Math.min(7000, params.filterCutoff * 2 ** brighter),
      filterDecay: params.filterDecay + (fm ? (bite + brighter) * 0.8 : 0) + (pluck ? soft * 3 : 0),
      attack: params.attack + (0.9 - params.attack) * soft,
      release: params.release + soft * 0.3,
    };
    const long = seconds * 2 ** ((sustain - 0.5) * 3);
    const loud = level / (1 + thick * 0.5);
    play(hz, long, loud, glide, time, mode);
    if (thick) {
      const copy = (ratio: number, amount: number) =>
        play(hz.map(f => f * ratio), long, loud * amount * thick, glide && glide.map(f => f * ratio), time, mode);
      copy(1.0045 + thick * 0.004, 0.85); // a second player slightly sharp
      copy(0.5, 0.6);                     // and one an octave down
    }
    engine.synthParams = params;
    rack.melody = chain.melody;
  };
}
