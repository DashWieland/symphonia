import type { Break } from "./schedule";
import type { SurrealParams, DrumVoice, SynthMode } from "./types";
import { SHARED } from "./moods";
import { MoodRack } from "./mood-rack";

// How fast a melody note fades once its written length is over (time constant, seconds).
// 150ms after the end it is about 43dB down.
const NOTE_RELEASE = 0.03;

// Maps surreal emotional params to real synthesis params
function mapSurrealToSynth(surreal: SurrealParams) {
  return {
    // Oscillator
    detune: surreal.grotesqueness * 50,
    harmonicSpread: surreal.grotesqueness * 0.8,
    waveformMix: surreal.grotesqueness,

    // Filter
    filterCutoff: 8200 * 0.09 ** surreal.institutionalDecay, // closes evenly to the ear, to 740Hz
    filterDecay: 0.1 + surreal.institutionalDecay * 1.2,

    chew: surreal.institutionalDecay,

    // Glitch
    glitchProb: surreal.digitalCorruption * 0.4,
    pitchRandom: surreal.digitalCorruption * 200,

    // Envelope
    release: NOTE_RELEASE * (1 - surreal.grotesqueness * 0.35), // the folder lifts quiet tails, so they end sooner
    attack: 0.001 + (1 - surreal.visceralTension) * 0.3,
    resonance: 1 + surreal.visceralTension * 10, // cap at 11 (was 26) — prevents self-oscillation
    compression: surreal.visceralTension * 0.8,
    // Drum tails: longer with decay, choked with tension
    // Decay lets hits sag, grotesque swells them, tension clips them short
    drumTail: (0.73 + surreal.institutionalDecay * 0.6 + surreal.grotesqueness * 0.6) * (1 - surreal.visceralTension * 0.55),

    // Space
    reverbSize: 0.1 + surreal.cosmicDread * 0.9,
    // Dread opens the room up, tension pulls the walls in
    reverbWet: (0.035 + surreal.cosmicDread * 0.34) * (1 - surreal.visceralTension * 0.8),
    delayWet: 0.15 * (1 - surreal.visceralTension * 0.8),
    windUp: surreal.visceralTension * 1.2, // octaves the drums climb by the end of the bar
    strain: surreal.visceralTension * 200, // cents a note is pulled up while it lasts
    dry: 0.75 * (1 - surreal.cosmicDread * 0.35),
    delayFeedback: surreal.cosmicDread * 0.6,  // stays well under 1, so echoes always die away
    pitchShift: -surreal.cosmicDread * 7,      // cap at -7 semitones (was -12)
    sag: surreal.cosmicDread ** 1.5 * 3,       // semitones a held note sinks before it ends
    delayTime: 0.1 + surreal.cosmicDread * 0.4,
  };
}

type SynthMappedParams = ReturnType<typeof mapSurrealToSynth>;


/** Brings the three synth voices to the same loudness against the drums (checks/moods.html). */
const VOICE_LEVEL: Record<SynthMode, number> = { subtractive: 1, fm: 0.38, pluck: 1 };

type Sends = { room: GainNode; closet: GainNode; echo: GainNode; slap: GainNode };
type Channel = { rack: MoodRack; panners: Map<DrumVoice, StereoPannerNode>; compressor: DynamicsCompressorNode; dry: GainNode; sends: Sends };

export class AudioEngine {
  // voice.ts borrows ctx, synthParams and rack to shape the melody's voice around each note
  ctx: BaseAudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private limiter: DynamicsCompressorNode | null = null; // hard limiter before output
  private reverbNode: ConvolverNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private delayFilter: BiquadFilterNode | null = null; // highpass in feedback to prevent low-freq buildup
  private reverbGain: GainNode | null = null;
  private delayGain: GainNode | null = null;
  private dryGain: GainNode | null = null;
  // Moods placed on single steps choose what goes INTO the reverb and echo, so a tail rings on over the clean steps after it
  private sends: Sends | null = null;
  private spaces: Record<keyof Sends, AudioNode> | null = null;
  // Most rings share one channel. A ring with moods of its own gets a channel of its own, made the first time it's needed
  private shared: Channel | null = null;
  private readonly channels = new Map<number, Channel>();
  private loop = 0;
  private depth = 0; // the Dread slider, which sets the size of the room

  synthParams = mapSurrealToSynth({
    grotesqueness: 0.15,
    institutionalDecay: 0.1,
    digitalCorruption: 0.0,
    visceralTension: 0.3,
    cosmicDread: 0.2,
  });

  // ── Cached buffers to avoid per-hit allocation ──
  private noiseBufferShort: AudioBuffer | null = null;  // ~0.08s for hihats/rim
  private noiseBufferMed: AudioBuffer | null = null;    // ~0.2s for snare/clap
  private noiseBufferLong: AudioBuffer | null = null;   // ~0.4s for open hat/cymbal
  private distortionCurveCache = new Map<number, Float32Array<ArrayBuffer>>();
  private lastReverbSize = -1;
  rack: MoodRack | null = null; // what the moods do to the whole sound
  // Stereo panner per drum voice — persistent nodes created on init
  private drumPanners = new Map<DrumVoice, StereoPannerNode>();
  // Pan positions: kick/snare center, others spread across stereo field
  private static readonly DRUM_PAN: Record<DrumVoice, number> = {
    kick: 0,        // dead center
    snare: 0,       // dead center
    hihat: -0.3,    // slightly left
    clap: 0.15,     // slightly right
    tom: -0.4,      // left
    rim: 0.4,       // right
    cymbal: 0.35,   // right
    perc: -0.25,    // slightly left
  };

  /** Source of randomness for glitches. WAV export swaps in a seeded one so every pass of the loop is identical. */
  random: () => number = Math.random;
  /** Told whenever a mood breaks what a ring was meant to play. Only the picture listens. */
  broke?: (what: Break) => void;

  /** Called whenever the browser starts, suspends or interrupts audio. */
  onStateChange: ((state: string) => void) | null = null;

  /** Pass an OfflineAudioContext to render to a file instead of the speakers. */
  async init(context?: BaseAudioContext) {
    if (this.ctx) return;
    if (context) {
      this.ctx = context;
    } else {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    this.ctx.onstatechange = () => this.onStateChange?.(this.getState());

    // ── Gain staging ──
    // Sources -> mood rack -> compressor (tame dynamics) -> dry/wet split -> masterGain -> limiter -> output
    // Goal: never clip at output regardless of effect settings

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.8; // conservative — setMasterVolume scales this

    // Pre-effects compressor: tame source dynamics
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -12;
    this.compressor.knee.value = 10;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.1;

    this.noiseBufferShort = this.createNoiseBuffer(0.1);
    this.noiseBufferMed = this.createNoiseBuffer(0.25);
    this.noiseBufferLong = this.createNoiseBuffer(0.5);

    this.rack = new MoodRack(this.ctx);
    this.rack.output.connect(this.compressor);

    // Drum stereo panners — one per voice, all route to the rack
    const voices: DrumVoice[] = ["kick", "snare", "hihat", "clap", "tom", "rim", "cymbal", "perc"];
    for (const voice of voices) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = AudioEngine.DRUM_PAN[voice];
      panner.connect(this.rack.drums);
      this.drumPanners.set(voice, panner);
    }

    // Hard limiter right before output — the safety net
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;   // catches anything above -3dB
    this.limiter.knee.value = 0;         // hard knee = brick wall
    this.limiter.ratio.value = 20;       // near-infinite ratio
    this.limiter.attack.value = 0.001;   // instant catch
    this.limiter.release.value = 0.05;   // quick release to avoid pumping

    // Analyser for visualizations

    // Reverb (convolver with generated impulse)
    this.reverbNode = this.ctx.createConvolver();
    this.reverbNode.buffer = this.createReverbImpulse(2, 2);
    this.lastReverbSize = 0.5;

    // Delay with highpass in feedback loop to prevent low-frequency buildup
    this.delayNode = this.ctx.createDelay(2);
    this.delayNode.delayTime.value = 0.3;
    this.delayFeedback = this.ctx.createGain();
    this.delayFeedback.gain.value = 0.2;
    this.delayFilter = this.ctx.createBiquadFilter();
    this.delayFilter.type = "highpass";
    this.delayFilter.frequency.value = 200; // cut bass from feedback loop
    this.delayFilter.Q.value = 0.7;
    const delayDulling = this.ctx.createBiquadFilter(); // each echo comes back darker
    delayDulling.type = "lowpass";
    delayDulling.frequency.value = 3500;

    // Wet/dry mix — gains are conservative so sum doesn't exceed ~1.0
    this.reverbGain = this.ctx.createGain();
    this.reverbGain.gain.value = 0.2;
    this.delayGain = this.ctx.createGain();
    this.delayGain.gain.value = 0.15;
    this.dryGain = this.ctx.createGain();
    this.dryGain.gain.value = 0.75; // dry + reverb + delay ≈ 0.75 + 0.2 + 0.15 = 1.1

    // Routing: compressor -> dry/wet split -> masterGain -> limiter -> output
    this.compressor.connect(this.dryGain);
    this.dryGain.connect(this.masterGain);
    const { ctx, compressor } = this;
    const send = (to: AudioNode, value: number) => {
      const g = ctx.createGain();
      g.gain.value = value;
      compressor.connect(g).connect(to);
      return g;
    };
    const closet = this.ctx.createConvolver(); // the small room and the single echo that clean steps use
    closet.buffer = this.createReverbImpulse(1.05, 3.76, 0.085);
    closet.connect(this.reverbGain);
    const slap = this.ctx.createDelay(0.5);
    slap.delayTime.value = 0.1;
    slap.connect(this.delayGain);
    this.sends = { room: send(this.reverbNode, 1), closet: send(closet, 0), echo: send(this.delayNode, 1), slap: send(slap, 0) };
    this.spaces = { room: this.reverbNode, closet, echo: this.delayNode, slap };
    this.shared = { rack: this.rack, panners: this.drumPanners, compressor: this.compressor, dry: this.dryGain, sends: this.sends };
    this.reverbNode.connect(this.reverbGain);
    this.reverbGain.connect(this.masterGain);
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayFilter); // feedback goes through highpass
    this.delayFilter.connect(delayDulling);
    delayDulling.connect(this.delayNode);         // then back into delay
    this.delayNode.connect(this.delayGain);
    this.delayGain.connect(this.masterGain);
    this.masterGain.connect(this.limiter);
    this.limiter.connect(this.ctx.destination);

  }

  // Create a reusable noise buffer (generated once, played many times)
  private createNoiseBuffer(duration: number): AudioBuffer {
    if (!this.ctx) throw new Error("AudioContext not initialized");
    const length = Math.ceil(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /** `darkness` (0-1) takes the top off the tail as it fades. */
  private createReverbImpulse(duration: number, decay: number, darkness = 0): AudioBuffer {
    if (!this.ctx) throw new Error("AudioContext not initialized");
    const rate = this.ctx.sampleRate;
    const length = Math.ceil(rate * duration);
    const buffer = this.ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let smoothed = 0;
      for (let i = 0; i < length; i++) {
        const left = 1 - i / length;
        smoothed += (1 - darkness * (1 - 0.3 * left ** 3)) * (Math.random() * 2 - 1 - smoothed);
        data[i] = smoothed * left ** decay;
      }
    }
    return buffer;
  }

  /** Where a ring's sound goes: its own channel if it has moods of its own, otherwise the one the rest share. */
  private channel(ring: number): Channel | null {
    if (ring === SHARED || !this.ctx || !this.spaces || !this.masterGain) return this.shared;
    let own = this.channels.get(ring);
    if (own) return own;
    const { ctx, spaces, masterGain } = this;
    const rack = new MoodRack(ctx, false);
    const compressor = ctx.createDynamicsCompressor();
    compressor.knee.value = 10;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.1;
    rack.output.connect(compressor);
    if (this.loop) rack.setLoop(this.loop);
    const panners = new Map<DrumVoice, StereoPannerNode>();
    for (const [voice, pan] of Object.entries(AudioEngine.DRUM_PAN) as [DrumVoice, number][]) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      panner.connect(rack.drums);
      panners.set(voice, panner);
    }
    const send = (to: AudioNode) => {
      const g = ctx.createGain();
      g.gain.value = 0;
      compressor.connect(g).connect(to);
      return g;
    };
    own = { rack, panners, compressor, dry: send(masterGain), sends: { room: send(spaces.room), closet: send(spaces.closet), echo: send(spaces.echo), slap: send(spaces.slap) } };
    this.channels.set(ring, own);
    return own;
  }

  /** The parts of the moods that can't change from step to step: the size of the room, the echo's timing, the crushers' grit.
   *  There is one room, as big as the ring with the most Dread needs. */
  setRoom(surreal: SurrealParams, own: [ring: number, surreal: SurrealParams][] = []) {
    if (!this.ctx || !this.reverbGain || !this.delayGain) return;
    this.depth = Math.max(surreal.cosmicDread, ...own.map(([, s]) => s.cosmicDread));
    const p = mapSurrealToSynth({ ...surreal, cosmicDread: this.depth });
    const now = this.ctx.currentTime;
    this.reverbGain.gain.value = 1;
    this.delayGain.gain.value = 1;
    this.delayNode?.delayTime.setTargetAtTime(p.delayTime, now, 0.1);
    this.delayFeedback?.gain.setTargetAtTime(p.delayFeedback, now, 0.1);
    this.shared?.rack.setGrit(surreal.institutionalDecay);
    for (const [ring, s] of own) this.channel(ring)?.rack.setGrit(s.institutionalDecay);
    if (Math.abs(p.reverbSize - this.lastReverbSize) > 0.08) {
      this.lastReverbSize = p.reverbSize;
      this.rebuildReverb(0.5 + p.reverbSize * 5.5, 1.6 + (1 - p.reverbSize) * 2.4, p.reverbSize * 0.85);
    }
  }

  /** Everything played from here on goes through this ring's channel and is shaped by these moods. */
  useRing(ring: number, surreal: SurrealParams, wind = 0) {
    this.synthParams = mapSurrealToSynth(surreal);
    this.wind = wind;
    const channel = this.channel(ring);
    if (!channel) return;
    this.rack = channel.rack;
    this.drumPanners = channel.panners;
  }

  /** Set a channel's moods for one step, from an exact time. Call before scheduling what plays on it. */
  placeMoods(surreal: SurrealParams, at: number, ring = SHARED) {
    const channel = this.channel(ring);
    if (!channel) return;
    channel.rack.setMoods(surreal, at);
    const p = mapSurrealToSynth(surreal);
    const deep = this.depth > 0 ? Math.min(1, surreal.cosmicDread / this.depth) : 0;
    const to = (param: AudioParam, value: number) => param.setTargetAtTime(value, at, 0.01);
    to(channel.sends.room.gain, p.reverbWet * deep);
    to(channel.sends.closet.gain, p.reverbWet * (1 - deep));
    to(channel.sends.echo.gain, p.delayWet * deep);
    to(channel.sends.slap.gain, p.delayWet * (1 - deep));
    to(channel.dry.gain, p.dry);
    to(channel.compressor.ratio, 1 + p.compression * 8);
    to(channel.compressor.threshold, -12 - p.compression * 16);
  }

  setMasterVolume(vol: number) {
    if (this.masterGain && this.ctx) {
      // vol 0-1 maps to gain 0-1.0 (limiter catches anything above)
      this.masterGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.05);
    }
  }

  // Play a synthesized drum hit at a precise scheduled time
  // All drum voices respond to surreal parameters for cohesive sound shaping
  playDrum(voice: DrumVoice, velocity: number, accent: boolean, time?: number) {
    if (!this.ctx || !this.compressor) return;
    const when = time ?? this.ctx.currentTime;
    const vol = velocity * (accent ? 1.1 : 0.85);
    const p = this.synthParams;
    // Route through voice-specific stereo panner (falls back to compressor if panner not ready)
    const dest = this.drumPanners.get(voice) ?? this.compressor;

    // Grotesque: every hit comes out a different size, up to most of an octave either way
    // Tension: they climb as the bar winds up
    const warp = p.waveformMix > 0 ? (this.random() * 2 - 1) * p.waveformMix * 0.8 : 0;
    this.hitSize = 2 ** (warp + p.windUp * this.wind);

    const glitchDetune = this.random() < p.glitchProb
      ? (this.random() - 0.5) * p.pitchRandom
      : 0;

    switch (voice) {
      case "kick":
        this.synthKick(when, vol, glitchDetune, p, dest);
        break;
      case "snare":
        this.synthSnare(when, vol, glitchDetune, p, dest);
        break;
      case "hihat":
        this.synthHihat(when, vol, false, glitchDetune, p, dest);
        break;
      case "clap":
        this.synthClap(when, vol, glitchDetune, p, dest);
        break;
      case "tom":
        this.synthTom(when, vol, glitchDetune, p, dest);
        break;
      case "rim":
        this.synthRim(when, vol, glitchDetune, p, dest);
        break;
      case "cymbal":
        this.synthHihat(when, vol, true, glitchDetune, p, dest);
        break;
      case "perc":
        this.synthPerc(when, vol, glitchDetune, p, dest);
        break;
    }
  }

  /** Call once per step while playing, sound or no sound: it keeps the moods' background noises alive. */
  playStep(time: number, seconds: number, step: number, wind: number, rootHz: number) {
    this.wind = wind;
    // Decay: patches of tape are chewed, so some steps dip. Never beat one
    const chewed = step > 0 && this.random() < this.synthParams.chew * 0.4 ? this.synthParams.chew * (0.4 + this.random() * 0.45) : 0;
    this.rack?.step(time, seconds, step, wind, rootHz, chewed);
  }

  /** For export: the loop's length, so slow wobbles can be made to repeat with it. */
  setLoop(seconds: number) {
    this.loop = seconds;
    this.shared?.rack.setLoop(seconds);
    for (const { rack } of this.channels.values()) rack.setLoop(seconds);
  }

  /** How far this drum hit is stretched from its usual pitch. Set by playDrum, read by the drum voices. */
  private hitSize = 1;
  private wind = 0; // how wound up Tension is right now, 0 to 1

  /** Play one note or chord. `glideTo` bends it into the next note's pitches before it ends. */
  playNotes(frequencies: number[], duration: number, velocity: number, glideTo: number[] | null, time?: number, synthMode?: SynthMode) {
    if (!this.ctx || !this.rack || frequencies.length === 0) return;
    const mode = synthMode ?? "subtractive";
    this.rack.speak(frequencies[0]!, time ?? this.ctx.currentTime, duration, VOICE_LEVEL[mode]);
    switch (mode) {
      case "fm":
        this.playNotesFM(frequencies, duration, velocity, glideTo, time);
        break;
      case "pluck":
        this.playNotesPluck(frequencies, duration, velocity, glideTo, time);
        break;
      default:
        this.playNotesSubtractive(frequencies, duration, velocity, glideTo, time);
        break;
    }
  }

  /** Volume shape for held notes. The attack is a share of the note's own length, so a short
   *  note can never still be fading in when it should be fading out. */
  private shapeHeldNote(gain: AudioParam, now: number, duration: number, volume: number, attack: number) {
    const peak = now + Math.max(0.002, attack * Math.min(duration, 1));
    gain.value = 0;
    gain.setValueAtTime(0, now);
    gain.linearRampToValueAtTime(volume, peak);
    gain.setTargetAtTime(volume * 0.7, peak, duration * 0.4);
    gain.setTargetAtTime(0, now + duration, this.synthParams.release);
  }

  /** Set an oscillator's pitch, bending to the matching note of `glideTo` over the last part of the note. */
  private setPitch(osc: OscillatorNode, frequency: number, index: number, glideTo: number[] | null, now: number, duration: number, ratio = 1, detune = 0) {
    osc.frequency.value = frequency * ratio;
    osc.detune.value = detune;
    const target = glideTo?.[Math.min(index, glideTo.length - 1)];
    // Dread sinks a note while it lasts, Tension pulls it up. A slide has to come back to pitch first
    const sag = this.synthParams.sag - this.synthParams.strain * this.wind / 100;
    if (Math.abs(sag) >= 0.05) {
      osc.detune.setValueAtTime(detune, now + duration * 0.2);
      osc.detune.linearRampToValueAtTime(detune - sag * 100, now + duration * (target ? 0.6 : 1));
      if (target) osc.detune.linearRampToValueAtTime(detune, now + duration);
    }
    if (target === undefined) return;
    osc.frequency.setValueAtTime(frequency * ratio, now + duration * 0.6);
    osc.frequency.exponentialRampToValueAtTime(target * ratio, now + duration);
  }

  // ── Subtractive synthesis (original): dual osc + sub + filter + distortion ──
  private playNotesSubtractive(frequencies: number[], duration: number, velocity: number, glideTo: number[] | null, time?: number) {
    if (!this.ctx || !this.rack) return;
    const now = time ?? this.ctx.currentTime;
    const end = now + duration + this.synthParams.release * 8; // inaudible by now, so stopping can't click
    const p = this.synthParams;
    const voiceVol = velocity * 0.4 / Math.max(1, frequencies.length * 0.7);

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    const distortion = this.ctx.createWaveShaper();
    const curveKey = Math.round(p.waveformMix * 20);
    let curve = this.distortionCurveCache.get(curveKey);
    if (!curve) {
      curve = this.makeDistortionCurve(p.waveformMix * 200);
      this.distortionCurveCache.set(curveKey, curve);
    }
    distortion.curve = curve;

    filter.type = "lowpass";
    filter.frequency.value = p.filterCutoff;
    filter.Q.value = p.resonance;
    filter.frequency.setValueAtTime(p.filterCutoff * 2, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(p.filterCutoff * 0.3, 100), now + p.filterDecay);

    this.shapeHeldNote(gain.gain, now, duration, voiceVol, p.attack);

    filter.connect(distortion);
    distortion.connect(gain);
    gain.connect(this.rack.melody);

    for (const [index, frequency] of frequencies.entries()) {
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = p.waveformMix < 0.33 ? "sine" : p.waveformMix < 0.66 ? "sawtooth" : "square";
      this.setPitch(osc1, frequency, index, glideTo, now, duration, 1, p.detune + (this.random() < p.glitchProb ? (this.random() - 0.5) * p.pitchRandom : 0));
      osc2.type = "sawtooth";
      this.setPitch(osc2, frequency, index, glideTo, now, duration, 1 + p.harmonicSpread * 0.01, -p.detune);

      const sub = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      sub.type = "sine";
      this.setPitch(sub, frequency, index, glideTo, now, duration, 0.5);
      subGain.gain.setValueAtTime(0.15, now);
      subGain.gain.setTargetAtTime(0, now + duration * 0.5, duration * 0.25);
      sub.connect(subGain);
      subGain.connect(filter);

      osc1.connect(filter);
      osc2.connect(filter);
      osc1.start(now);
      osc2.start(now);
      sub.start(now);
      osc1.stop(end);
      osc2.stop(end);
      sub.stop(end);
      osc1.onended = () => {
        osc1.disconnect(); osc2.disconnect(); sub.disconnect(); subGain.disconnect();
        if (index === 0) { filter.disconnect(); distortion.disconnect(); gain.disconnect(); }
      };
    }
  }

  // ── FM synthesis: carrier + modulator for metallic, bell-like, and evolving tones ──
  private playNotesFM(frequencies: number[], duration: number, velocity: number, glideTo: number[] | null, time?: number) {
    if (!this.ctx || !this.rack) return;
    const now = time ?? this.ctx.currentTime;
    const end = now + duration + this.synthParams.release * 8; // inaudible by now, so stopping can't click
    const p = this.synthParams;
    const voiceVol = velocity * 0.35 / Math.max(1, frequencies.length * 0.7);

    // FM routing: modulator → carrier → filter → output
    // Surreal routing:
    // grotesqueness → mod index (more harmonics, more metallic)
    // institutionalDecay → mod decay (how fast the brightness fades)
    // visceralTension → carrier attack sharpness
    // cosmicDread → mod ratio drift (inharmonic, bell-like)
    const modIndex = 80 + p.waveformMix * 600; // modulation depth: 80-680 Hz
    const modRatio = 2 + p.pitchShift * -0.05; // ~2.0 at 0 dread, ~2.35 at max — slightly inharmonic
    const modDecay = 0.05 + p.filterDecay * 0.8; // how fast modulation fades

    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(p.filterCutoff * 3, 12000), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(p.filterCutoff * 0.5, 200), now + p.filterDecay);
    filter.Q.value = Math.min(p.resonance * 0.5, 5); // gentler resonance for FM

    const masterGain = this.ctx.createGain();
    this.shapeHeldNote(masterGain.gain, now, duration, voiceVol, p.attack * 0.5);

    filter.connect(masterGain);
    masterGain.connect(this.rack.melody);

    for (const [index, frequency] of frequencies.entries()) {
      // Modulator oscillator
      const mod = this.ctx.createOscillator();
      const modGain = this.ctx.createGain();
      mod.type = "sine";
      this.setPitch(mod, frequency, index, glideTo, now, duration, modRatio);
      // Mod depth starts high and decays — creates the classic FM "plonk"
      modGain.gain.value = 0; // nothing until the note starts
      modGain.gain.setValueAtTime(modIndex, now);
      modGain.gain.exponentialRampToValueAtTime(Math.max(modIndex * 0.05, 1), now + modDecay);

      // Carrier oscillator — frequency modulated by modulator
      const carrier = this.ctx.createOscillator();
      carrier.type = "sine";
      this.setPitch(carrier, frequency, index, glideTo, now, duration, 1, p.detune * 0.5 + (this.random() < p.glitchProb ? (this.random() - 0.5) * p.pitchRandom : 0));

      // Second carrier at slight detune for width
      const carrier2 = this.ctx.createOscillator();
      carrier2.type = "sine";
      this.setPitch(carrier2, frequency, index, glideTo, now, duration, 1, -p.detune * 0.3 + p.harmonicSpread * 5);

      // Route: mod → carrier.frequency (FM)
      mod.connect(modGain);
      modGain.connect(carrier.frequency);
      modGain.connect(carrier2.frequency);

      carrier.connect(filter);
      carrier2.connect(filter);

      // The carriers start a moment early, still silent. Modulating an oscillator in the very
      // block it starts in makes Chrome give every note a different phase, and so a different level.
      const early = Math.max(0, now - 0.004);
      mod.start(now);
      carrier.start(early);
      carrier2.start(early);
      mod.stop(end);
      carrier.stop(end);
      carrier2.stop(end);
      carrier.onended = () => {
        carrier.disconnect(); carrier2.disconnect(); mod.disconnect(); modGain.disconnect();
        if (index === 0) { filter.disconnect(); masterGain.disconnect(); }
      };
    }
  }

  // ── Pluck synthesis: sharp attack with fast filter decay for guitar/harp/kalimba tones ──
  private playNotesPluck(frequencies: number[], duration: number, velocity: number, glideTo: number[] | null, time?: number) {
    if (!this.ctx || !this.rack) return;
    const now = time ?? this.ctx.currentTime;
    const end = now + duration + this.synthParams.release * 8; // inaudible by now, so stopping can't click
    const p = this.synthParams;
    const voiceVol = velocity * 0.45 / Math.max(1, frequencies.length * 0.7);

    // Pluck character:
    // grotesqueness → noise burst brightness and waveform
    // institutionalDecay → how fast the pluck decays
    // visceralTension → attack sharpness, more "snap"
    // cosmicDread → body resonance, darker tone
    const pluckDecay = 0.15 + (1 - p.compression) * 0.3; // shorter with tension
    const bodyDecay = duration * (0.4 + p.filterDecay * 0.3); // tail length from decay param
    const brightStart = 3000 + p.filterCutoff * 0.8; // initial brightness
    const darkEnd = Math.max(200, p.filterCutoff * 0.15); // how dark it gets

    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    // Fast filter sweep is the pluck character — starts bright, decays quickly
    filter.frequency.setValueAtTime(Math.min(brightStart, 12000), now);
    filter.frequency.exponentialRampToValueAtTime(darkEnd, now + pluckDecay);
    filter.Q.value = 1 + p.resonance * 0.3; // mild resonance for body

    const masterGain = this.ctx.createGain();
    // Sharp attack, natural decay
    masterGain.gain.setValueAtTime(voiceVol, now); // instant attack
    masterGain.gain.setTargetAtTime(glideTo ? voiceVol * 0.4 : 0, now + bodyDecay * 0.15, bodyDecay * 0.35);
    masterGain.gain.setTargetAtTime(0, now + duration, this.synthParams.release);

    filter.connect(masterGain);
    masterGain.connect(this.rack.melody);

    for (const [index, frequency] of frequencies.entries()) {
      // Main tone — triangle or sawtooth depending on grotesqueness
      const osc = this.ctx.createOscillator();
      osc.type = p.waveformMix < 0.5 ? "triangle" : "sawtooth";
      this.setPitch(osc, frequency, index, glideTo, now, duration, 1, p.detune * 0.3 + (this.random() < p.glitchProb ? (this.random() - 0.5) * p.pitchRandom : 0));

      // Noise burst for the "pick" transient
      const burstDur = 0.008 + p.compression * 0.008; // punchier with tension
      this.playNoiseBuffer(this.noiseBufferShort, now, burstDur, voiceVol * 0.6, "highpass", 4000, 1, this.rack.melody);

      // Octave harmonic for shimmer (fades faster)
      const harm = this.ctx.createOscillator();
      const harmGain = this.ctx.createGain();
      harm.type = "sine";
      this.setPitch(harm, frequency, index, glideTo, now, duration, 2);
      harmGain.gain.setValueAtTime(voiceVol * (0.15 + p.harmonicSpread * 0.15), now);
      harmGain.gain.exponentialRampToValueAtTime(0.001, now + pluckDecay * 0.6);
      harm.connect(harmGain);
      harmGain.connect(filter);

      osc.connect(filter);
      osc.start(now);
      harm.start(now);
      osc.stop(end);
      harm.stop(end);
      osc.onended = () => {
        osc.disconnect(); harm.disconnect(); harmGain.disconnect();
        if (index === 0) { filter.disconnect(); masterGain.disconnect(); }
      };
    }
  }

  /** Generate the reverb impulse response (~5-15ms of work). Live playback defers it so the
   *  calling frame isn't blocked. Offline rendering needs it in place before it starts. */
  private rebuildReverb(duration: number, decay: number, darkness: number) {
    const build = () => {
      if (this.reverbNode) this.reverbNode.buffer = this.createReverbImpulse(duration, decay, darkness);
    };
    if (this.ctx instanceof OfflineAudioContext) build();
    else setTimeout(build, 0);
  }

  private makeDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
    const samples = 257; // odd, so silence stays silent instead of becoming a constant offset
    const curve = new Float32Array(samples) as Float32Array<ArrayBuffer>;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = ((Math.PI + amount) * x) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  // Play a cached noise buffer (no allocation per hit)
  private playNoiseBuffer(buffer: AudioBuffer | null, time: number, duration: number, vol: number, filterType: BiquadFilterType, filterFreq: number, filterQ: number, dest?: AudioNode) {
    if (!this.ctx || !this.compressor || !buffer) return;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const gain = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = dest === this.rack?.melody ? filterFreq : Math.min(16000, filterFreq * this.hitSize);
    filter.Q.value = filterQ;
    gain.gain.setValueAtTime(vol, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(dest ?? this.compressor);
    source.start(time);
    source.stop(time + duration + 0.05);
    source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
  }

  /** Sweep a drum's pitch. The oscillator also needs the starting pitch as its resting value:
   *  Chrome otherwise begins some hits at the default 440Hz, so no two kicks sound the same. */
  private sweepPitch(osc: OscillatorNode, from: number, to: number, time: number, seconds: number) {
    osc.frequency.value = from * this.hitSize;
    osc.frequency.setValueAtTime(from * this.hitSize, time);
    osc.frequency.exponentialRampToValueAtTime(to * this.hitSize, time + seconds);
  }

  private synthKick(time: number, vol: number, detune: number, p: SynthMappedParams, dest: AudioNode) {
    if (!this.ctx || !this.compressor) return;
    // Surreal routing:
    // grotesqueness (via detune/harmonicSpread) → pitch range warping, harmonic loudness
    // institutionalDecay (via filterDecay) → tail length
    // visceralTension (via attack/compression) → transient punch
    // cosmicDread (via pitchShift) → lower sub pitch
    const tailMult = p.drumTail;
    const subDrop = 35 + p.pitchShift * 1.5; // lower floor when cosmic dread high (pitchShift is negative)
    const clickVol = vol * (0.25 + p.compression * 0.25); // more transient punch with tension

    // Main body: sine with pitch sweep
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    this.sweepPitch(osc, 160 + detune * 0.5 + p.detune * 0.3, Math.max(20, subDrop), time, 0.18 * tailMult);
    gain.gain.setValueAtTime(vol * 0.85, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.5 * tailMult);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.6 * tailMult);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    // Second harmonic for body/warmth — louder with grotesqueness
    const osc2 = this.ctx.createOscillator();
    const gain2 = this.ctx.createGain();
    osc2.type = "sine";
    this.sweepPitch(osc2, 320 + detune + p.detune * 0.5, 70, time, 0.1 * tailMult);
    gain2.gain.setValueAtTime(vol * (0.2 + p.harmonicSpread * 0.2), time);
    gain2.gain.exponentialRampToValueAtTime(0.001, time + 0.12 * tailMult);
    osc2.connect(gain2);
    gain2.connect(dest);
    osc2.start(time);
    osc2.stop(time + 0.2 * tailMult);
    osc2.onended = () => { osc2.disconnect(); gain2.disconnect(); };
    // Noise click for transient attack — punchier with tension
    this.playNoiseBuffer(this.noiseBufferShort, time, 0.02, clickVol, "highpass", 2000, 1, dest);
  }

  private synthSnare(time: number, vol: number, detune: number, p: SynthMappedParams, dest: AudioNode) {
    if (!this.ctx || !this.compressor) return;
    // Surreal routing:
    // grotesqueness → body frequency warping, noise Q
    // institutionalDecay → noise tail length, filter darkening
    // visceralTension → tighter body snap, brighter noise
    // cosmicDread → lower body pitch
    const tailMult = p.drumTail;
    const noiseFreq = 2000 + Math.min(p.filterCutoff, 6000) * 0.3; // darker when decayed
    const snapSpeed = 0.06 - p.compression * 0.02; // tighter snap with tension (0.04–0.06)

    // Body tone: sine for warmth
    const body = this.ctx.createOscillator();
    const bodyGain = this.ctx.createGain();
    body.type = "sine";
    body.frequency.value = (170 + detune * 0.2 + p.detune * 0.4) * this.hitSize;
    bodyGain.gain.setValueAtTime(vol * 0.4, time);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, time + 0.08 * tailMult);
    body.connect(bodyGain);
    bodyGain.connect(dest);
    body.start(time);
    body.stop(time + 0.12 * tailMult);
    body.onended = () => { body.disconnect(); bodyGain.disconnect(); };
    // Snap tone: triangle for attack character — tighter with tension
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = (230 + detune * 0.3 + p.detune * 0.3) * this.hitSize;
    oscGain.gain.setValueAtTime(vol * (0.4 + p.compression * 0.2), time);
    oscGain.gain.exponentialRampToValueAtTime(0.001, time + Math.max(0.02, snapSpeed));
    osc.connect(oscGain);
    oscGain.connect(dest);
    osc.start(time);
    osc.stop(time + Math.max(0.04, snapSpeed) + 0.02);
    osc.onended = () => { osc.disconnect(); oscGain.disconnect(); };
    // Noise: frequency responds to filter cutoff (decay), duration to tail
    this.playNoiseBuffer(this.noiseBufferMed, time, 0.18 * tailMult, vol * 0.85, "bandpass", noiseFreq, 1.5 + p.harmonicSpread, dest);
  }

  private synthHihat(time: number, vol: number, open: boolean, detune: number, p: SynthMappedParams, dest: AudioNode) {
    // Surreal routing:
    // grotesqueness → spread between body/shimmer bands
    // institutionalDecay → open duration, filter darkening
    // visceralTension → tighter closed hat
    // cosmicDread → lower body frequency
    const baseDuration = open ? 0.3 : 0.06;
    const tailMult = open ? (0.8 + p.filterDecay * 0.4) : (1.0 - p.compression * 0.3); // tension tightens closed hats
    const duration = baseDuration * Math.max(0.4, tailMult);
    const bodyFreq = 6000 + detune * 2 - p.pitchShift * 100; // cosmic dread shifts body down (pitchShift is negative)
    const shimmerFreq = 10000 + detune + p.detune * 20; // grotesqueness widens gap

    const buf = open ? this.noiseBufferLong : this.noiseBufferShort;
    // Lower band for body
    this.playNoiseBuffer(buf, time, duration, vol * 0.5, "bandpass", Math.max(2000, bodyFreq), 2 + p.harmonicSpread, dest);
    // Upper band for shimmer/brightness
    this.playNoiseBuffer(buf, time, duration * 0.7, vol * 0.4, "highpass", Math.max(4000, shimmerFreq), 1, dest);
  }

  private synthClap(time: number, vol: number, _detune: number, p: SynthMappedParams, dest: AudioNode) {
    if (!this.ctx || !this.compressor) return;
    // Surreal routing:
    // visceralTension → tighter spacing between bursts, sharper
    // institutionalDecay → longer tail
    // grotesqueness → wider bandwidth (lower Q)
    const burstSpacing = 0.015 - p.compression * 0.005; // 0.01–0.015 — tighter with tension
    const tailMult = p.drumTail;
    const clapQ = 3 - p.harmonicSpread * 1.5; // grotesqueness opens up the bandwidth

    // Multiple micro-bursts using cached noise
    for (let i = 0; i < 3; i++) {
      const t = time + i * Math.max(0.008, burstSpacing);
      this.playNoiseBuffer(this.noiseBufferShort, t, 0.04, vol * 0.9, "bandpass", 2000, Math.max(0.5, clapQ), dest);
    }
    // Tail — longer with decay
    this.playNoiseBuffer(this.noiseBufferMed, time + 0.04, 0.11 * tailMult, vol * 1.0, "bandpass", 2500, 2, dest);
  }

  private synthTom(time: number, vol: number, detune: number, p: SynthMappedParams, dest: AudioNode) {
    if (!this.ctx || !this.compressor) return;
    // Surreal routing:
    // grotesqueness → start pitch, detune
    // institutionalDecay → decay length
    // cosmicDread → lower floor pitch
    const tailMult = p.drumTail;
    const floorPitch = Math.max(30, 60 + p.pitchShift * 2); // lower with cosmic dread

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    this.sweepPitch(osc, 120 + detune * 0.4 + p.detune * 0.3, floorPitch, time, 0.2 * tailMult);
    gain.gain.setValueAtTime(vol * 0.7, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.3 * tailMult);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.35 * tailMult);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }

  private synthRim(time: number, vol: number, detune: number, p: SynthMappedParams, dest: AudioNode) {
    if (!this.ctx || !this.compressor) return;
    // Surreal routing:
    // grotesqueness → frequency warping
    // visceralTension → sharper, shorter decay
    const decay = 0.03 - p.compression * 0.01; // tighter with tension

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "square";
    osc.frequency.value = (800 + detune + p.detune * 2) * this.hitSize;
    gain.gain.setValueAtTime(vol * 0.8, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + Math.max(0.01, decay));
    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + Math.max(0.02, decay) + 0.02);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }

  private synthPerc(time: number, vol: number, detune: number, p: SynthMappedParams, dest: AudioNode) {
    if (!this.ctx || !this.compressor) return;
    // Surreal routing:
    // grotesqueness → start/end pitch spread
    // institutionalDecay → tail length
    // visceralTension → sharper attack
    const tailMult = p.drumTail;
    const startFreq = 600 + detune + p.detune * 2;
    const endFreq = Math.max(80, 200 + p.pitchShift * 5);

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    this.sweepPitch(osc, startFreq, endFreq, time, 0.05 * tailMult);
    gain.gain.setValueAtTime(vol * 1.0, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.1 * tailMult);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.15 * tailMult);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }

  get currentTime(): number {
    return this.ctx?.currentTime ?? 0;
  }

  get isReady(): boolean {
    return this.ctx !== null;
  }

  async resume() {
    // Anything but running: suspended by the browser, or interrupted by a phone call on iOS
    if (this.ctx && this.ctx.state !== "running" && !(this.ctx instanceof OfflineAudioContext)) {
      await (this.ctx as AudioContext).resume();
    }
  }

  getState(): string {
    return this.ctx?.state ?? "uninitialized";
  }
}
