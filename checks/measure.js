// Measurements shared by the sound checks. Everything here works on interleaved stereo samples.
import { renderLoop } from "/src/export-utils.ts";

const db = v => 10 * Math.log10(Math.max(v, 1e-12));

/** Render four different rolls of a pattern, optionally only its drums or only its melody. */
export async function render(pattern, part = "all") {
  const p = structuredClone(pattern);
  if (part === "melody") p.drumTracks.forEach(t => { t.muted = true; });
  if (part === "drums") p.melodyTrack.muted = true;
  return renderLoop(p, 4, true);
}

/** Perceived loudness in LUFS (ITU-R BS.1770 weighting, no gate): bass counts for less than it measures. */
export async function loudness({ samples, sampleRate }) {
  const frames = samples.length / 2, pad = 8192;
  const ctx = new OfflineAudioContext(2, frames + pad, sampleRate);
  const buffer = ctx.createBuffer(2, frames + pad, sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < frames + pad; i++) d[i] = samples[((i - pad + frames * 4) % frames) * 2 + ch]; // lead in with the end of the loop
  }
  const source = ctx.createBufferSource(); source.buffer = buffer;
  const shelf = ctx.createIIRFilter([1.5308412300503478, -2.6509799951547297, 1.169079079921587], [1, -1.6636551132560204, 0.7125954280732254]);
  const high = ctx.createIIRFilter([1, -2, 1], [1, -1.9891696736297957, 0.9891990357870394]);
  source.connect(shelf).connect(high).connect(ctx.destination); source.start();
  const out = await ctx.startRendering();
  let sum = 0;
  for (let ch = 0; ch < 2; ch++) { const d = out.getChannelData(ch); for (let i = pad; i < d.length; i++) sum += d[i] * d[i]; }
  return -0.691 + db(sum / frames);
}

// Energy in 24 bands from 40Hz to 14kHz, every 46ms
function picture({ samples, sampleRate }) {
  const N = 2048, frames = [], hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const edges = Array.from({ length: 25 }, (_, i) => 40 * (14000 / 40) ** (i / 24) * N / sampleRate);
  for (let at = 0; at + N <= samples.length / 2; at += N) {
    const re = new Float64Array(N), im = new Float64Array(N); // left as real, right as imaginary: both channels in one transform
    for (let i = 0; i < N; i++) { re[i] = samples[(at + i) * 2] * hann[i]; im[i] = samples[(at + i) * 2 + 1] * hann[i]; }
    fft(re, im);
    frames.push(edges.slice(0, 24).map((lo, b) => {
      let sum = 0; const from = Math.max(1, Math.round(lo)), to = Math.max(from + 1, Math.round(edges[b + 1]));
      for (let k = from; k < to; k++) sum += re[k] ** 2 + im[k] ** 2 + re[N - k] ** 2 + im[N - k] ** 2;
      return sum;
    }));
  }
  const top = Math.max(...frames.flat());
  return frames.map(f => f.map(v => Math.max(-50, db(v / top))));
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
    const a = -2 * Math.PI * k / len, c = Math.cos(a), s = Math.sin(a), p = i + k, q = p + len / 2;
    const x = re[q] * c - im[q] * s, y = re[q] * s + im[q] * c;
    re[q] = re[p] - x; im[q] = im[p] - y; re[p] += x; im[p] += y;
  }
}

/** How different two loops of equal length sound: the average gap in dB between their pictures, volume aside. */
export function difference(a, b) {
  const x = picture(a), y = picture(b), n = Math.min(x.length, y.length);
  let sum = 0, count = 0;
  for (let i = 0; i < n; i++) for (let k = 0; k < 24; k++) if (x[i][k] > -50 || y[i][k] > -50) { sum += Math.abs(x[i][k] - y[i][k]); count++; }
  return sum / count;
}

/** How loud the quietest tenth of the loop is, in dB below the loop's own level. Hiss lifts this. */
export function background({ samples }) {
  const size = 882, levels = [];
  for (let at = 0; at + size <= samples.length; at += size) { let sum = 0; for (let i = 0; i < size; i++) sum += samples[at + i] ** 2; levels.push(sum / size); }
  const mean = levels.reduce((a, b) => a + b, 0) / levels.length;
  return db(levels.sort((a, b) => a - b)[Math.floor(levels.length / 10)] / mean);
}
