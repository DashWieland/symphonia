import type { PatternState } from "./types";

// Keeps work safe: the current state and recent undo steps survive a reload.

const STORAGE_KEY = "symphonia_session";
const STORED_UNDO_STEPS = 15;

/** Everything undo has to put back. Restoring the pattern alone would leave it under the wrong name. */
export interface Session {
  pattern: PatternState;
  activePreset: string;
  canvasName: string | null;
  currentPatternId: number | null;
  scratchpad: PatternState | null;
}

export interface StoredSession {
  current: Session;
  undo: Session[];
}

function isPattern(p: unknown): p is PatternState {
  const pattern = p as PatternState | null;
  return typeof pattern?.tempo === "number"
    && Array.isArray(pattern.drumTracks)
    && pattern.drumTracks.every(t => Array.isArray(t?.steps) && t.steps.length > 0)
    && Array.isArray(pattern.melodyTrack?.steps)
    && typeof pattern.surreal?.cosmicDread === "number";
}

function isSession(s: unknown): s is Session {
  const session = s as Session | null;
  return isPattern(session?.pattern) && typeof session?.activePreset === "string";
}

export function loadSession(): StoredSession | null {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as StoredSession | null;
    if (!stored || !isSession(stored.current)) return null;
    return { current: stored.current, undo: (stored.undo ?? []).filter(isSession) };
  } catch {
    return null;
  }
}

export function saveSession({ current, undo }: StoredSession): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ current, undo: undo.slice(-STORED_UNDO_STEPS) }));
  } catch {
    // Storage full or blocked. The work itself matters more than its undo steps.
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ current, undo: [] })); } catch { /* nothing left to try */ }
  }
}
