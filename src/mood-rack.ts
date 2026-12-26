import type { SurrealParams } from "./types";

// The effects each mood adds to the whole sound, on top of what it does to single notes and hits.
// At zero every one of them is out of the way.
//
//   drums ──► fold ─► mouth ─┐
//   melody ─► fold ─► mouth ─┴► ring ─► crush ─► tape ─► tone ─► squeeze ─► trim ─► output
//             └ Grotesque ┘   Corruption  └──── Decay ────┘       Tension
//   drone (Dread) and slide whistle (Tension) join before the trim,
//   and only sound while steps are being played.

/** Delay through the tape path at rest, in seconds. Wow and flutter swing around it. */
export const TAPE_SECONDS = 0.0065;

const CURVE_SAMPLES = 4097; // odd, so silence lands exactly on the middle sample
const FOLDS = Math.PI * 4;

/** Formants of five vowels (Hz). Grotesque makes the melody speak a different one on every note. */
const VOWELS = [[730, 1090, 2440], [300, 870, 2240], [270, 2290, 3010], [570, 840, 2410], [530, 1840, 2480]] as const;

/** How many dB each mood adds at full, and how late in its travel (as a power). The trim takes this
 *  back out, so a mood changes the sound and not the volume. Measured with checks/moods.html. */
const ADDED_DB: Record<keyof SurrealParams, [db: number, power: number]> = {
  grotesqueness: [3.3, 1],
  institutionalDecay: [-5, 2.5],
  digitalCorruption: [-1.5, 1],
  visceralTension: [8, 1],
  cosmicDread: [3, 3],
};

function shaper(ctx: BaseAudioContext, shape: (x: number) => number): WaveShaperNode {
  const node = ctx.createWaveShaper();
  node.curve = Float32Array.from({ length: CURVE_SAMPLES }, (_, i) => shape((i * 2) / (CURVE_SAMPLES - 1) - 1));
  return node;
}

export class MoodRack {
  readonly drums: GainNode;
  readonly melody: GainNode;
  readonly output: GainNode;

  private readonly drumFold: { pre: GainNode; post: GainNode };
  private readonly melodyFold: { pre: GainNode; post: GainNode };
  private readonly mouth: BiquadFilterNode[]; // the melody's
  private readonly drumMouth: BiquadFilterNode[];
  private readonly voice: GainNode; // evens out the synth voices. After the folder, so it can't starve it
  private readonly ringDry: GainNode;
  private readonly ringWet: GainNode;
  private readonly crusher: WaveShaperNode;
  private readonly chewed: GainNode; // dips where the tape is damaged
  private readonly wow: GainNode;
  private readonly flutter: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly squeeze: BiquadFilterNode; // takes the low end away as the bar winds up
  private readonly drone: GainNode;
  private readonly droneTone: BiquadFilterNode;
  private readonly whistle: GainNode;
  private readonly bed: GainNode; // opens while steps play, so nothing drones on after stop
  private readonly whistleGate: GainNode;
  private readonly droneOscs: OscillatorNode[];
  private whistleOsc: OscillatorNode | null = null; // a new one each bar, so every bar and every export pass is the same
  private readonly cycles: { osc: OscillatorNode; hz: number }[] = [];
  private readonly crushCurves = new Map<number, Float32Array<ArrayBuffer>>();
  private bits = 16;
  private floor = 20; // Hz the squeeze starts from: a worn tape has no bottom
  private tension = 0;
  private loop = 0;

  constructor(private readonly ctx: BaseAudioContext) {
    const gain = (value: number) => { const g = ctx.createGain(); g.gain.value = value; return g; };
    const filter = (type: BiquadFilterType, hz: number, q = 0.7) => {
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = hz; f.Q.value = q;
      return f;
    };
    const running = (type: OscillatorType, hz: number) => {
      const osc = ctx.createOscillator();
      osc.type = type; osc.frequency.value = hz; osc.start();
      return osc;
    };
    const cycling = (type: OscillatorType, hz: number) => {
      const osc = running(type, hz);
      this.cycles.push({ osc, hz });
      return osc;
    };
    const folder = () => {
      const pre = gain(0.04), post = gain(1 / (0.04 * FOLDS));
      pre.connect(shaper(ctx, x => Math.sin(x * FOLDS))).connect(post);
      return { pre, post };
    };

    this.output = gain(1);
    this.bed = gain(0);
    this.bed.connect(this.output);

    // Grotesque: a wave folder. Quiet sounds stay round, loud ones turn inside out
    this.drumFold = folder();
    this.melodyFold = folder();
    this.drums = this.drumFold.pre;
    this.melody = this.melodyFold.pre;
    const mouth = () => VOWELS[0].map((hz, i) => filter("peaking", hz, 5 + (i % 2)));
    const through = (from: AudioNode, filters: BiquadFilterNode[]) => filters.reduce<AudioNode>((node, next) => node.connect(next), from);
    this.mouth = mouth();
    this.drumMouth = mouth();
    const sum = gain(1);
    through(this.drumFold.post, this.drumMouth).connect(sum);
    this.voice = gain(1);
    through(this.melodyFold.post, this.mouth).connect(this.voice).connect(sum);

    // Corruption: a ring modulator parked on a wrong frequency
    this.ringDry = gain(1);
    this.ringWet = gain(0);
    const ring = gain(0);
    cycling("square", 311).connect(ring.gain);
    this.crusher = ctx.createWaveShaper();
    this.crusher.curve = this.crushCurve(16);
    sum.connect(this.ringDry).connect(this.crusher);
    sum.connect(ring).connect(this.ringWet).connect(this.crusher);

    // Decay: a worn tape. Pitch wanders and the top goes. No hiss: it sat over everything from halfway up
    const tape = ctx.createDelay(0.05);
    tape.delayTime.value = TAPE_SECONDS;
    this.chewed = gain(1);
    this.wow = gain(0);
    this.flutter = gain(0);
    cycling("sine", 0.9).connect(this.wow).connect(tape.delayTime);
    cycling("triangle", 6.7).connect(this.flutter).connect(tape.delayTime);
    this.tone = filter("lowpass", 20000);
    this.squeeze = filter("highpass", 20);
    this.crusher.connect(tape).connect(this.chewed).connect(this.tone).connect(this.squeeze).connect(this.output);

    // Dread: a drone under the floor, on the root and its fifth
    this.drone = gain(0);
    this.droneTone = filter("lowpass", 70, 3);
    this.droneOscs = [running("sawtooth", 32), running("sawtooth", 32), running("sine", 48)];
    this.droneOscs.forEach(osc => osc.connect(this.droneTone));
    this.droneTone.connect(this.drone).connect(this.bed);

    // Tension: a slide whistle
    this.whistle = gain(0);
    this.whistleGate = gain(0);
    this.whistleGate.connect(this.whistle).connect(this.bed);
  }

  /** Set every effect from the moods. Safe to call many times a second. */
  setMoods(surreal: SurrealParams) {
    const now = this.ctx.currentTime;
    const to = (param: AudioParam, value: number, smooth = 0.06) => param.setTargetAtTime(value, now, smooth);
    const { grotesqueness: g, institutionalDecay: d, digitalCorruption: c, visceralTension: n, cosmicDread: z } = surreal;

    // Small signals pass the folder at the same level however hard it is driven
    const drive = (fold: { pre: GainNode; post: GainNode }, pre: number, lift: number) => {
      to(fold.pre.gain, pre);
      to(fold.post.gain, lift / (pre * FOLDS));
    };
    drive(this.melodyFold, 0.04 + g ** 1.4 * 0.9, 1 + g * 0.45);
    drive(this.drumFold, 0.03 + g ** 1.4 * 0.65, 1 - g * 0.3);
    this.mouth.forEach((f, i) => to(f.gain, g ** 0.8 * [18, 16, 12][i]!));
    this.drumMouth.forEach((f, i) => to(f.gain, g ** 0.8 * [22, 22, 18][i]!));

    to(this.ringWet.gain, c * 0.5);
    to(this.ringDry.gain, 1 - c * 0.4);

    const bits = Math.round(16 - d ** 0.6 * 10); // reaches audible grit early, and stops short of buzzing
    if (bits !== this.bits) {
      this.bits = bits;
      this.crusher.curve = this.crushCurve(bits);
    }
    to(this.wow.gain, d * 0.0055, 0.3);
    to(this.flutter.gain, d ** 2 * 0.0002, 0.3);
    to(this.tone.frequency, 20000 * 0.1 ** (d ** 0.8) * 0.25 ** z, 0.1); // Dread swallows the light too

    this.floor = 20 + d * 140;
    this.tension = n;

    to(this.drone.gain, z ** 1.5 * 0.12, 0.3);
    to(this.droneTone.frequency, 70 + z * 160, 0.3);
    to(this.whistle.gain, Math.min(1, n * 4) * (0.045 + n * 0.02), 0.1); // there from the first tenth

    // Moods overlap, so together they add less than the sum of what each adds alone
    const effects = (Object.keys(ADDED_DB) as (keyof SurrealParams)[])
      .map(mood => ADDED_DB[mood][0] * surreal[mood] ** ADDED_DB[mood][1]);
    const added = Math.hypot(...effects.filter(db => db > 0));
    const lost = effects.filter(db => db < 0).reduce((sum, db) => sum + db, 0);
    to(this.output.gain, 10 ** (-(added + lost) / 20));
  }

  /** Keep the background sounds going for one more step. `wind` is how wound up Tension is right now
   *  and `chewed` how far the tape dips on this step, both 0 to 1. */
  step(time: number, seconds: number, step: number, wind: number, rootHz: number, chewed: number) {
    const hold = (gate: AudioParam, value: number) => {
      gate.cancelScheduledValues(time); // the previous step's fade-out, which this step replaces
      gate.setTargetAtTime(value, time, value ? seconds / 3 : 0.01);
      gate.setTargetAtTime(0, time + seconds * 1.6, 0.05);
    };
    hold(this.bed.gain, 1);
    this.chewed.gain.setTargetAtTime(1 - chewed, time, 0.015);
    // Tension: a whistle climbs to the root and lets go on beat one
    const letGo = wind === 0;
    hold(this.whistleGate.gain, letGo ? 0 : 0.2 + wind * 0.8);
    let top = rootHz;
    while (top < 1000) top *= 2;
    const pitch = top * 2 ** ((wind - 1) * (0.6 + this.tension * 1.4));
    if (letGo) {
      this.whistleOsc?.stop(time + 0.1);
      this.whistleOsc = null;
    } else if (!this.whistleOsc) {
      this.whistleOsc = this.ctx.createOscillator();
      this.whistleOsc.frequency.value = pitch;
      this.whistleOsc.connect(this.whistleGate);
      this.whistleOsc.start(time);
    } else {
      this.whistleOsc.frequency.setTargetAtTime(pitch, time, seconds / 2);
    }

    // The drums speak too, a different vowel on every step
    const vowel = VOWELS[step * 2 % VOWELS.length] ?? VOWELS[0];
    this.drumMouth.forEach((f, i) => f.frequency.setTargetAtTime(vowel[i]!, time, 0.01));

    // Everything thins out as it winds up, and the bottom drops back in on beat one
    this.squeeze.frequency.setTargetAtTime(this.floor + this.tension * wind ** 1.5 * 1100, time, letGo ? 0.002 : seconds / 3);
    this.squeeze.Q.setTargetAtTime(0.7 + this.tension * wind * 2, time, 0.02);

    let low = rootHz;
    while (low > 60) low /= 2;
    // Set, not ramped: restarting a ramp every step makes Chrome lose phase, and exported loops stop repeating
    [1, 1.007, 1.5].forEach((ratio, i) => this.droneOscs[i]!.frequency.setValueAtTime(this.fitLoop(low * ratio), time));
  }

  /** Get ready for a note: set its voice's level and move the mouth to the vowel for this pitch.
   *  The mouth keeps chewing towards the next vowel while the note lasts. */
  speak(frequency: number, time: number, duration: number, level: number) {
    const pitch = Math.round(12 * Math.log2(frequency / 440) + 69);
    const [from, to] = [VOWELS[(pitch * 7) % VOWELS.length] ?? VOWELS[0], VOWELS[(pitch * 7 + 2) % VOWELS.length] ?? VOWELS[0]];
    this.voice.gain.setTargetAtTime(level, time, 0.002);
    this.mouth.forEach((f, i) => {
      f.frequency.setTargetAtTime(from[i]!, time, 0.01);
      f.frequency.setTargetAtTime(to[i]!, time + duration * 0.3, duration * 0.25);
    });
  }

  /** For export: retune the slow cycles so each fits a whole number of times into the loop, and it joins. */
  setLoop(seconds: number) {
    this.loop = seconds;
    for (const { osc, hz } of this.cycles) osc.frequency.value = this.fitLoop(hz);
  }

  private fitLoop(hz: number): number {
    return this.loop ? Math.max(1, Math.round(hz * this.loop)) / this.loop : hz;
  }

  /** A staircase that rounds amplitude to `bits` levels. */
  private crushCurve(bits: number): Float32Array<ArrayBuffer> {
    let curve = this.crushCurves.get(bits);
    if (!curve) {
      const samples = 65537, steps = 2 ** bits;
      curve = new Float32Array(samples);
      for (let i = 0; i < samples; i++) curve[i] = Math.round(((i * 2) / (samples - 1) - 1) * steps) / steps;
      this.crushCurves.set(bits, curve);
    }
    return curve;
  }
}
