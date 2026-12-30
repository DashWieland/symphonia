import type { DrumStep, MelodyStep } from "./types";
import type { LoopSet } from "./pattern-text";
import { fromOldPattern, knownPreset, packSet, unpackSet } from "./pattern-text";
import { MOOD_KEYS } from "./moods";
import { emptyMelodyStep } from "./presets";

// A link holds a whole loop, all four scenes of it, in the part after the #, which never leaves the browser.
// "#s=" is the packed text of pattern-text.ts, compressed. "#p=" is the older kind that held one pattern.

async function through(bytes: Uint8Array<ArrayBuffer>, change: CompressionStream | DecompressionStream) {
  const stream = new Blob([bytes]).stream().pipeThrough(change);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));

/** The part of a link after the #. */
export async function encodeLink(set: LoopSet): Promise<string> {
  const packed = await through(new TextEncoder().encode(packSet(set)), new CompressionStream("deflate-raw"));
  return `s=${toBase64(packed).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

/** Read what a link holds. Null if it isn't a loop, or is damaged. */
export async function decodeLink(hash: string): Promise<LoopSet | null> {
  const text = hash.replace(/^#/, "");
  try {
    if (text.startsWith("p=")) return decodeOldLink(decodeURIComponent(text.slice(2)));
    if (!text.startsWith("s=")) return null;
    const bytes = fromBase64(text.slice(2).replaceAll("-", "+").replaceAll("_", "/"));
    return unpackSet(new TextDecoder().decode(await through(bytes, new DecompressionStream("deflate-raw"))));
  } catch {
    return null;
  }
}

export const isLoopLink = (hash: string) => /^#[ps]=/.test(hash);

// ── Links made before scenes ──

interface OldLink {
  t: number;    // tempo
  sw?: number;  // swing
  sc: string;   // scale
  rn?: number;  // rootNote
  sm?: string;  // synthMode
  mv?: number;  // masterVolume
  su: number[]; // the moods, in the order of MOOD_KEYS
  d: string[];  // drums: two characters a step, loudness 0-F then flags (1 active, 2 accent)
  m: string;    // melody: steps between commas, flags (1 active, 2 slide, 4 tie) + notes joined by "+" + "v" + loudness
  dm: number;   // muted drums, one bit each
  mm?: number;  // melody muted
  dv: number[]; // drum volumes
  mlv?: number; // melody volume
  pn?: string;  // the preset it started from
}

function oldDrumSteps(text: string): DrumStep[] {
  return (text.match(/../g) ?? []).map(([loud, flags]) => {
    const bits = parseInt(flags!, 16);
    return { active: (bits & 1) !== 0, velocity: parseInt(loud!, 16) / 15, accent: (bits & 2) !== 0 };
  });
}

function oldMelodySteps(text: string): MelodyStep[] {
  return text.split(",").map(part => {
    const bits = parseInt(part[0] ?? "0", 16);
    const [notes = "", loud = "b"] = part.slice(1).split("v");
    if (!(bits & 1)) return emptyMelodyStep();
    return {
      active: true, slide: (bits & 2) !== 0, tie: (bits & 4) !== 0,
      notes: notes ? notes.split("+").map(Number) : [],
      velocity: parseInt(loud || "b", 16) / 15,
    };
  });
}

function decodeOldLink(text: string): LoopSet | null {
  const o = JSON.parse(new TextDecoder().decode(fromBase64(text))) as OldLink;
  if (typeof o.t !== "number" || !o.sc || !Array.isArray(o.su) || !Array.isArray(o.d)) return null;
  const pattern = fromOldPattern({
    tempo: o.t, swing: o.sw, scale: o.sc, rootNote: o.rn, synthMode: o.sm, masterVolume: o.mv,
    surreal: Object.fromEntries(MOOD_KEYS.map((key, i) => [key, o.su[i]])),
    drumTracks: o.d.map((steps, i) => ({ steps: oldDrumSteps(steps), muted: (o.dm & (1 << i)) !== 0, volume: o.dv?.[i] })),
    melodyTrack: { steps: oldMelodySteps(o.m), muted: o.mm === 1, volume: o.mlv },
  });
  return { scenes: [{ pattern, preset: knownPreset(o.pn) }, null, null, null], cur: 0, name: "" };
}
