import { fromOldPattern, isOldPattern, knownPreset, packSet } from "./pattern-text";
import type { LoopSet, Scene } from "./pattern-text";

// Keeps the work, in this browser only: what's open now, and the loops that have been given a name.

const NOW = "symphonia_now";
const LOOPS = "symphonia_loops";
// Where the Symphonia before this one kept its work. Read once to bring it over, and never written to.
const OLD_NOW = "symphonia_session";
const OLD_LOOPS = "symphonia_patterns";

/** What's open. `V` is whatever the screen wants to remember about itself, `U` its undo steps. */
export interface Work<V, U> {
  now: string;           // the open set, packed
  view?: V;
  past?: (U[] | null)[]; // recent undo steps, for each scene
  shelf?: string[];      // the sets that were open before a link or a saved loop took their place
}

export interface SavedLoop {
  id: string;
  name: string;
  at: number; // when it was saved
  data: string;
}

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // full, or blocked
  }
}

/** Keep what's open. False if this browser won't. The work matters more than its undo steps, so those go first. */
export function keepWork<V, U>(work: Work<V, U>): boolean {
  return write(NOW, work) || write(NOW, { ...work, past: undefined }) || write(NOW, { now: work.now, view: work.view });
}

export function loadWork<V, U>(): Work<V, U> | null {
  const work = read(NOW) as Work<V, U> | null;
  return typeof work?.now === "string" ? work : oldWork();
}

/** What was open in the old Symphonia. A scratchpad put aside there comes along as a second scene. */
function oldWork(): { now: string } | null {
  const old = (read(OLD_NOW) as { current?: { pattern?: unknown; activePreset?: string; canvasName?: string | null; scratchpad?: unknown } } | null)?.current;
  if (!isOldPattern(old?.pattern)) return null;
  const scenes: (Scene | null)[] = [{ pattern: fromOldPattern(old.pattern), preset: knownPreset(old.activePreset) }, null, null, null];
  if (isOldPattern(old.scratchpad) && JSON.stringify(old.scratchpad) !== JSON.stringify(old.pattern)) {
    scenes[1] = { pattern: fromOldPattern(old.scratchpad), preset: knownPreset(null) };
  }
  return { now: packSet({ scenes, cur: 0, name: old.canvasName ?? "" }) };
}

const readLoops = () => read(LOOPS) as SavedLoop[] | null;

/** The named loops, newest first. The first time, the old Symphonia's patterns are brought over. */
export function listLoops(): SavedLoop[] {
  let loops = readLoops();
  if (!Array.isArray(loops)) {
    loops = oldLoops();
    write(LOOPS, loops);
  }
  return loops.filter(l => typeof l?.data === "string").sort((a, b) => b.at - a.at);
}

function oldLoops(): SavedLoop[] {
  const old = read(OLD_LOOPS) as { id: number; name: string; preset: string; data: string; updatedAt: string }[] | null;
  if (!Array.isArray(old)) return [];
  return old.flatMap(({ id, name, preset, data, updatedAt }) => {
    let pattern: unknown;
    try { pattern = JSON.parse(data); } catch { return []; }
    if (!isOldPattern(pattern)) return [];
    const set: LoopSet = { scenes: [{ pattern: fromOldPattern(pattern), preset: knownPreset(preset) }, null, null, null], cur: 0, name: String(name) };
    return [{ id: `old-${id}`, name: String(name), at: Date.parse(updatedAt) || 0, data: packSet(set) }];
  });
}

/** Save under a name, over the loop that has it already. */
export function saveLoop(name: string, data: string): { saved: boolean; over: boolean } {
  const loops = listLoops();
  const old = loops.find(l => l.name === name);
  const id = old?.id ?? `loop-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return { saved: write(LOOPS, [...loops.filter(l => l !== old), { id, name, at: Date.now(), data }]), over: !!old };
}

export function deleteLoop(id: string) {
  write(LOOPS, listLoops().filter(l => l.id !== id));
}
