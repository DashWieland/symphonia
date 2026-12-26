import type { SurrealParams } from "./types";

// Director's sliders are a second way to hold the five moods. A slider's position is always
// worked out from the mood itself, so shaping one view can never undo what was shaped in another.

export type DirectorAxis = "mood" | "fidelity" | "space" | "stability" | "intensity";

/** Which mood each axis moves. `flip` means pushing right turns the mood down. */
const AXES: Record<DirectorAxis, { param: keyof SurrealParams; flip?: boolean }> = {
  mood: { param: "grotesqueness", flip: true }, // maudlin ↔ irreverent
  fidelity: { param: "institutionalDecay" },    // pristine ↔ corroded
  space: { param: "cosmicDread" },              // intimate ↔ cathedral
  stability: { param: "digitalCorruption" },    // rigid ↔ elastic
  intensity: { param: "visceralTension" },      // gentle ↔ violent
};

/** Slider position (-1 to 1) for the current moods. 0 is the preset, either end is the mood's own limit. */
export function directorValue(axis: DirectorAxis, surreal: SurrealParams, base: SurrealParams): number {
  const { param, flip } = AXES[axis];
  const moved = surreal[param] - base[param];
  if (Math.abs(moved) < 1e-6) return 0;
  const room = moved > 0 ? 1 - base[param] : base[param];
  return (moved / room) * (flip ? -1 : 1);
}

/** Moods after moving one slider. The other four are left alone. */
export function moveDirector(axis: DirectorAxis, value: number, surreal: SurrealParams, base: SurrealParams): SurrealParams {
  const { param, flip } = AXES[axis];
  const push = flip ? -value : value;
  const room = push > 0 ? 1 - base[param] : base[param];
  return { ...surreal, [param]: base[param] + push * room };
}
