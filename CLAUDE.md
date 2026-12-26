# Symphonia

Browser-based music groovebox at symphonia.blog. Pure static site — no server, no database.

## Stack

- **Runtime:** Bun
- **Framework:** React 19 + TypeScript (strict)
- **Build:** Vite 6
- **Styling:** Tailwind CSS v4 (via `@tailwindcss/vite` plugin)
- **State:** TanStack React Query
- **Hosting:** Vercel (auto-deploys on push to `main`)
- **Domain:** symphonia.blog (DNS managed by Vercel)

## Commands

```bash
bun run dev        # Local dev server
bun run build      # Production build → dist/
bun run typecheck  # TypeScript check only
bun run preview    # Preview production build locally
bun run test       # Logic checks (timing, Director, MIDI, saved session)
```

Sound checks: run the dev server and open `/checks/audio.html`. It renders through the real engine, silently, and lists what passes. Run it after any change to synthesis, timing or export.

Mood checks: `/checks/moods.html` measures how far each mood changes each preset, whether it changes the volume, and melody against drums. About seven minutes; `?preset=VHS`, `?mood=dread` or `?mood=together` narrow it. Glitches are random, so results move by about 0.6dB between runs. `/checks/travel.html` (about six minutes, same filters) checks that every part of each slider does something, and that Decay adds no hiss.

## Key Files

| File | Purpose |
|---|---|
| `src/App.tsx` | Entire UI (~3,700 lines). Read in sections, not all at once. |
| `src/audio-engine.ts` | Web Audio graph: drum synthesis, 3 synth modes, effects chain |
| `src/mood-rack.ts` | Effects the moods add to the whole sound: folder, vowels, ring mod, crusher, tape, squeeze, drone |
| `src/schedule.ts` | What plays on each step and when: swing, slides, the moods' dice, how long a loop is. Shared by playback, WAV and MIDI |
| `src/rings.ts` | Turning, resizing and evenly spreading a ring (any drum, or the melody) |
| `src/useSequencer.ts` | Playback hook: lookahead timer that walks the grid |
| `src/session.ts` | Autosave of the current work and recent undo steps |
| `src/director.ts` | Converts between Director's sliders and the five moods |
| `src/pattern-store.ts` | localStorage save/load (replaces old server DB) |
| `src/presets.ts` | 6 built-in presets + color scheme helpers |
| `src/types.ts` | All shared types: PatternState, SurrealParams, DrumTrack, etc. |
| `src/helpers.ts` | Music theory: scales, chords, arpeggios |
| `src/url-sharing.ts` | Compact base64 URL encoding of full pattern state |
| `src/export-utils.ts` | WAV (offline render of one seamless loop) and MIDI export |
| `checks/` | Logic checks, and the sound and mood check pages |
| `src/audio-context.tsx` | Singleton AudioEngine instance |

## Architecture

Everything runs client-side. No server.

```
App.tsx (UI)
  ├── useSequencer (timing/scheduling)
  │     └── AudioEngine (Web Audio graph, synthesis, effects)
  └── pattern-store (localStorage — save/load patterns)
```

## Pattern Persistence

Patterns are stored in `localStorage` under the key `symphonia_patterns` as a JSON array. No user accounts, no server. `src/pattern-store.ts` exposes `listPatterns`, `getPattern`, `savePattern`, `deletePattern`.

Work in progress is separate: `src/session.ts` keeps the current session and the last 15 undo steps under `symphonia_session`, saved shortly after each change. A shared link opens on top of it, so undo returns to the previous work.

## Rings

Every drum and the melody is a ring: its length is `steps.length`, from 2 to 16, and rings don't have to match. The clock counts up and never wraps. `scheduleStep` wraps that count at each ring's own length, so uneven rings drift apart and meet again after `loopSteps`. The moods wrap at `stepsPerBar`, so Tension still lets go on beat one. In the UI too, use `currentStep % steps.length`, never `currentStep` alone.

Exports run until the rings meet, up to 32 bars (`exportSteps`). Muted and empty rings don't count.

Shortening a ring keeps the cut steps in `spare`, so lengthening brings them back. Anything that writes a whole new set of steps must clear `spare`. Links don't carry it.

In Radial, dragging around a ring turns it and pulling a step in or out changes its loudness or pitch (`useRingDrag`). The ring strip (`RingBar`) does the same with buttons, in Radial and Classic.

## Undo

Undo and redo hold whole sessions (pattern, preset name, canvas name, scratchpad), not just patterns. In `App.tsx`, change the pattern through `edit` (one undo step) or `adjust` (one step per drag, for anything continuous). Calling `setPattern` directly makes a change that can't be undone.

## Making Changes

**Adding state to PatternState:**
1. Update `src/types.ts`
2. Update `src/url-sharing.ts` (encode/decode)
3. Update `src/presets.ts` (defaults for each preset)

**Adding a preset:**
1. Add to `src/presets.ts` with full `PatternState` + color scheme
2. The preset bar in `App.tsx` picks it up automatically

**Changing audio:**
- `src/audio-engine.ts` owns the Web Audio graph
- `src/schedule.ts` owns timing; `src/useSequencer.ts` only runs the clock
- Keep these concerns separate

**App.tsx is ~3,700 lines** — read it in sections. The main component is `Groovebox`. Its sections are marked with `{/* ── Name ── */}` comments: search for those rather than line numbers.

## Surreal Parameter Mapping

The 5 "emotional" parameters (0–1 range) map to real synthesis values:

| Parameter | Notes and hits (`audio-engine.ts`) | Whole sound (`mood-rack.ts`) | What gets played (`schedule.ts`) |
|---|---|---|---|
| `grotesqueness` | detune, harmonic spread, waveform, drums of random size and longer tails | wave folder, vowel filters | extra hits, dissonant extra notes, up to half the time |
| `institutionalDecay` | filter cutoff, longer drum tails | tape wobble, bit crusher, chewed-tape dips, dull top, thin bottom. No hiss: Dash dislikes it | worn, uneven velocities |
| `digitalCorruption` | pitch glitches | ring modulator | misread steps, stutters, dropped hits, wrong drums, octave jumps. Never on beat one, rarely on the other beats |
| `visceralTension` | sharp attacks, short dry drums, heavier compression; drums and notes pulled up in pitch | highpass that climbs through the bar. No slide whistle: Dash had it removed | rolls in twos then fours, clipped notes |
| `cosmicDread` | reverb, delay feedback (max 0.6, darker each time), low drums, notes that sink | drone, dull top | drifting hits |

Tension's idea is the wind-up: every bar climbs and lets go on beat one, the same way each time, with no dice. The slider sets how early it starts (`windAt` in `schedule.ts`) and how far it goes.

Mood curves are close to linear on purpose, so the whole slider is usable. Avoid powers that leave the bottom empty, and don't make the top so extreme that nobody goes there.

Each mood's extra loudness is taken back out by `ADDED_DB` in `mood-rack.ts`, and the synth voices are evened out by `VOICE_LEVEL` in `audio-engine.ts`. Both are measured numbers: after changing an effect or a voice, run the mood checks and adjust them.

## Deployment

Push to `main` → Vercel auto-deploys. No staging environment. Check the Vercel dashboard for build logs if something goes wrong.

## Gotchas

- `App.tsx` is large — read it in sections, not all at once
- The engine runs in an `OfflineAudioContext` for export and checks, so nothing in it may rely on wall-clock timers. Use `engine.random()` rather than `Math.random()` so export passes repeat
- Swing delays off-steps inside the grid. Never add it to the running clock, or it changes the tempo
- Set an oscillator's `frequency.value` as well as scheduling it: Chrome can start a hit at the default 440Hz otherwise. FM carriers start 4ms early for a similar reason
- Don't restart a ramp on a running oscillator's frequency every step (`setTargetAtTime`), even to the same value: Chrome loses a little phase each time and exported loops stop repeating. Use `setValueAtTime`
- Anything that sounds between notes (the drone) goes through the rack's `bed` gate, or it carries on after stop
- After editing engine files, restart the dev server before driving the engine from the console. Vite can otherwise serve the page and the console two separate engines
- Export adds notes a bar ahead by pausing the render. Scheduling a long loop all at once makes it many times slower, since every waiting note costs time
- LFO modulation must pick up current base values each cycle or it overwrites user changes
- BPM is a slider, not a text input
- `emptyMelodyStep` helper lives in `presets.ts` — don't duplicate it
- Memoization comparators in `App.tsx` must include all relevant props or renders go stale
- The "Scratchpad" concept: editing Blank Canvas turns it into Scratchpad, upgrades to a named preset on save
- Tailwind v4 via Vite plugin — no `tailwind.config.js` needed, it auto-scans all files
- SVG `fontSize` attributes are in SVG coordinate units, not screen pixels — don't scale them with Tailwind
