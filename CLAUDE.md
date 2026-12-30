# Symphonia

Browser-based music groovebox at symphonia.blog. Pure static site: no server, no database, no accounts.

## Direction

Symphonia is a weird, freaky groovebox for Dash to have on hand, not a product for an audience. Favour strangeness and hands-on play over onboarding or polish for strangers.

- **Playable first.** It has to be possible to write a tune, change one note, remove a hit and shape the sound. Before calling a change done, do those things with real clicks and look at the screen after each one.
- **The circle stays**, but press targets must be big. Pads pick a ring, the circle opens it.
- **Sound:** each mood has one clear idea spread evenly over its whole slider. No steady hiss, no slide whistle.
- **Look:** stylized and glitchy, driven by what's heard. Too clean is a fault. So are themes, depicted objects, clutter and the stock AI look.
- **Labels do a job.** Controls and folders appear when they matter.

**Where it stands (30 December 2026):** the circle version is on `feat/circle-screen`. symphonia.blog still runs the older React version from `main`. Merging to `main` puts it live, so don't merge until Dash is happy with the visuals. Not tried yet: a real phone, and how smooth it feels by eye. Ideas not started: a chance setting per step, a Redo button for touch.

## Stack

- **Language:** TypeScript (strict), with no framework. The screen is a canvas, plain HTML and one stylesheet
- **Build:** Vite 6, no plugins and no config file. The only dependencies are Vite and TypeScript
- **Package manager:** Bun (`bun.lock`)
- **Hosting:** Vercel (auto-deploys on push to `main`)
- **Domain:** symphonia.blog (DNS managed by Vercel)

It was a React app until December 2026. That screen (Classic grid, Radial, Director) is in git history before the circle replaced it.

## Commands

```bash
bun run dev        # Local dev server
bun run build      # Production build → dist/
bun run typecheck  # TypeScript check only
bun run preview    # Preview production build locally
bun run test       # Logic checks (timing, rings, moods, dice, MIDI, links, saving)
```

Sound checks: run the dev server and open `/checks/audio.html`. It renders through the real engine, silently, and lists what passes. Run it after any change to synthesis, timing or export.

Mood checks: `/checks/moods.html` measures how far each mood changes each preset, whether it changes the volume, and melody against drums. `/checks/travel.html` checks that every part of each slider does something, and that Decay adds no hiss. Each takes six or seven minutes, so open one tab per preset (`?preset=VHS`); `?mood=dread` narrows it too, and `moods.html` also takes `?mood=together`. They roll fresh dice for every bar, so results near a limit change from run to run. Before blaming a change, run the same check on `main`: Bosch and Cathedral with Corrupt, and Corrupted Nostalgia with Grotesque or Decay, already missed there in December 2026.

## Key Files

| File | Purpose |
|---|---|
| `index.html`, `src/style.css` | The page and how it looks |
| `src/screen.ts` | Everything on screen (~2,700 lines, in sections marked `// ----`). Fills in the page and answers every press |
| `src/figure.ts` | Drawing: where each ring sits, the shapes, what the moods do to them |
| `src/body.ts` | The living body in the middle, pulled by the moods and pushed by the hits |
| `src/colour.ts` | What every colour means |
| `src/print.ts` | Prints the picture in coarse dots and lets the sound break it (WebGL) |
| `src/measure.ts` | Renders each ring by itself, silently, to get the dim shapes on the circle |
| `src/dice.ts` | Randomize |
| `src/audio-engine.ts` | Web Audio graph: drum synthesis, 3 synth modes, effects chain |
| `src/mood-rack.ts` | Effects the moods add to the whole sound: folder, vowels, ring mod, crusher, tape, squeeze, drone |
| `src/voice.ts` | The melody's voice: Bright, Bite, Sustain, Soft, Thick |
| `src/moods.ts` | Where each mood acts and how much of it each ring gets |
| `src/schedule.ts` | What plays on each step and when: swing, slides, the moods' dice, how long a loop is |
| `src/player.ts` | Plays a pattern step by step with fixed dice. Playback, the drawing and WAV all go through it |
| `src/rings.ts` | Turning, resizing and evenly spreading a ring |
| `src/pattern-text.ts` | Loops written small, for saving and links. Also reads patterns from the old app |
| `src/store.ts` | Saving, in localStorage |
| `src/url-sharing.ts` | Links |
| `src/export-utils.ts` | WAV (offline render of one seamless loop) and MIDI export |
| `src/presets.ts`, `src/types.ts`, `src/helpers.ts` | Built-in presets, shared types, notes and scales |
| `checks/` | Logic checks, and the sound and mood check pages |

## How it fits together

```
screen.ts ── the clock (tick), input, drawing loop
  ├── player.ts ── schedule.ts, moods.ts, voice.ts ── AudioEngine + MoodRack
  ├── measure.ts ── the same player on a silent engine ── figure.ts draws the result
  ├── export-utils.ts ── the same player again, to a file
  └── store.ts, url-sharing.ts ── pattern-text.ts
```

What you see, what you hear and what you export come from the same `player()` with the same dice, so they match. Keep it that way: never call `Math.random()` for something that plays, use `engine.random()`. Every ring rolls its own dice on every step, so changing one ring never changes how another one sounds. Make dice with `diceFor(...)`: `seededRandom` gives nearly the same first roll for seeds that are close, which once made every ring and step roll alike.

## The screen

Rings go by number: 0 to 7 are the drums, 8 is the melody, 9 to 13 are the moods, which open on the circle like any ring.

Before changing the pattern call `mark(kind)`, or Undo won't know about it (repeats of one kind count as one step). Afterwards call `edited()`, which measures the ring again and refreshes the labels. `refresh()` alone only updates labels and saves.

The look: a printed picture that breaks where the sound breaks, with colour that always means something (`colour.ts`): every drum has its own, a melody note's comes from its pitch, every mood has its own, and what sounds flares nearly white. The page takes the preset's colour, pulled toward the strongest mood, so `BG` changes while the app runs: use `BG` and `tone()` as you draw, never a stored copy. Dash wants it stylized and glitchy like the music, but dislikes anything cartoonish, busy, literal or pasted on. So damage must always come from something you hear, never from a filter laid on top.

`figure.ts` and `body.ts` draw a clean picture on `#fig`, which also answers the pointer. `print.ts` puts it on `#glass`, over the whole window, in dots that go with the preset (`SCREENS`) unless the scene has its own (`print`, chosen under Loop); `dotted()` gives the controls the same ones. `scheduleStep` tells `engine.broke` whenever a mood stutters, drops, repeats, swaps, doubles or shifts something, and that step of that ring breaks in the same way on the picture. Everything that sounds also leaves the circle as an arc and travels outward. While the pointer is on the rings the picture holds still (`calm`), so what you press is where it looks. Words belong in the page (`tag()`), not in the picture, where they'd be broken up. Without WebGL the clean picture shows, and with reduced motion nothing bends or travels.

The open ring is named by a callout in the corner by the circle, with a line to the ring (`callOut()`). For the length of a step the name takes on what a mood did to the ring (`misname()`): KiKick for a stutter, another drum's name when that's what played. All type is IBM Plex Mono. Dash called a big serif italic heading over the controls an LLM tell, so don't bring back display type or that placement.

The controls under the ring are folders, one open at a time (`tab()`). A shut one says what's in it (`sayFolders()`). Play and Voice are there only for the melody (Play also while notes are held or latched), the step's own controls only while a step is picked, and the four kinds of Randomize only once Randomize is open.

The body in the middle (`body.ts`) is the play button and the moods in one: a tap plays or stops, a drag pulls the mood on that side. Its skin is a small simulation that every hit pushes on, and each mood changes how it behaves. It moves even when stopped, about 30 times a second, redrawing only the middle before it's printed again.

## Scenes

Four versions of a loop, A to D, sharing one tempo and swing. The globals `p`, `preset`, `gone`, `past` and `seen` belong to the open scene: `stash()` puts them away and `bringOut(i)` takes another one out.

## Saving

Everything is in `localStorage`:

- `symphonia_now`: what's open, the last 15 undo steps of each scene, and up to five sets that a link, a saved loop or New replaced. Saved shortly after each change. Undo goes back through those sets once a scene has no steps left
- `symphonia_loops`: loops saved by name
- `symphonia_session` and `symphonia_patterns`: from the old app. Read the first time to bring its work over, never written

Links are `#s=` followed by all four scenes, compressed. Links from the old app start with `#p=` and must keep opening: `checks/old-links.json` holds two made by its code.

The short field names in `pattern-text.ts` are in people's saved work and links. Add to them, never change what one means.

## Rings

Every drum, the melody and every placed mood is a ring: its length is `steps.length`, from 2 to 16, and rings don't have to match. The clock counts up and never wraps. `scheduleStep` wraps that count at each ring's own length, so uneven rings drift apart and meet again after `loopSteps`. An unplaced Tension wraps at `stepsPerBar`, so it still lets go on beat one.

Exports run until the rings meet, up to 32 bars (`exportSteps`). Muted and empty rings don't count.

Shortening a ring keeps the cut steps in `spare`, so lengthening brings them back. Anything that writes a whole new set of steps must clear `spare` (`forgetSpare`).

## Moods in the loop

A mood that isn't `placed` acts everywhere. A placed one acts only on its filled steps, each as strongly as it's filled. A ring can also have moods of its own (`own`), stored with what the shared slider stood at then, so moving the shared slider moves them in proportion (`follow`). Such a ring gets its own `MoodRack`.

A glitch placed on a step always happens there. Corrupt acting everywhere still goes by the dice.

## Making Changes

**Adding state to PatternState:** `src/types.ts`, then `shrink` and `grow` in `src/pattern-text.ts`, then the defaults in `src/presets.ts`. Older saved work won't have the new field, so `grow` needs a fallback.

**Adding a preset:** add it to `PRESETS` in `src/presets.ts`. The menu picks it up.

**Changing audio:** `src/audio-engine.ts` owns the graph, `src/schedule.ts` owns what plays when. `tick()` in `screen.ts` only runs the clock.

## Surreal Parameter Mapping

The 5 "emotional" parameters (0–1 range) map to real synthesis values:

| Parameter | Notes and hits (`audio-engine.ts`) | Whole sound (`mood-rack.ts`) | What gets played (`schedule.ts`) |
|---|---|---|---|
| `grotesqueness` | detune, harmonic spread, waveform, drums of random size and longer tails | wave folder, vowel filters | extra hits, dissonant extra notes, up to half the time |
| `institutionalDecay` | filter cutoff, longer drum tails | tape wobble, bit crusher, chewed-tape dips, dull top, thin bottom. No hiss: Dash dislikes it | worn, uneven velocities |
| `digitalCorruption` | pitch glitches | ring modulator | misread steps, stutters, dropped hits, wrong drums, octave jumps. Never on beat one, rarely on the other beats |
| `visceralTension` | sharp attacks, short dry drums, heavier compression; drums and notes pulled up in pitch | highpass that climbs through the bar. No slide whistle: Dash had it removed | rolls in twos then fours, clipped notes |
| `cosmicDread` | reverb, delay feedback (max 0.6, darker each time), low drums, notes that sink | drone, dull top | drifting hits |

Tension's idea is the wind-up: every bar climbs and lets go on beat one, the same way each time, with no dice. The slider sets how early it starts (`windAt` in `moods.ts`) and how far it goes.

Mood curves are close to linear on purpose, so the whole slider is usable. Avoid powers that leave the bottom empty, and don't make the top so extreme that nobody goes there.

Each mood's extra loudness is taken back out by `ADDED_DB` in `mood-rack.ts`, and the synth voices are evened out by `VOICE_LEVEL` in `audio-engine.ts`. Both are measured numbers: after changing an effect or a voice, run the mood checks and adjust them.

## Deployment

Push to `main` → Vercel auto-deploys. No staging environment. Check the Vercel dashboard for build logs if something goes wrong.

## Gotchas

- The engine runs in an `OfflineAudioContext` for the drawing, export and checks, so nothing in it may rely on wall-clock timers
- Browsers allow sound only after a press, so the engine starts in `wake()`. It must run once: `player()` wraps the engine's own methods, and a second time would wrap them twice
- Swing delays off-steps inside the grid. Never add it to the running clock, or it changes the tempo
- If the clock falls behind (a sleeping laptop, a stalled tab), `tick()` skips the missed steps rather than playing them all at once
- Set an oscillator's `frequency.value` as well as scheduling it: Chrome can start a hit at the default 440Hz otherwise. FM carriers start 4ms early for a similar reason
- Don't restart a ramp on a running oscillator's frequency every step (`setTargetAtTime`), even to the same value: Chrome loses a little phase each time and exported loops stop repeating. Use `setValueAtTime`
- Anything that sounds between notes (the drone) goes through the rack's `bed` gate, or it carries on after stop
- After editing engine files, restart the dev server before driving the engine from the console. Vite can otherwise serve the page and the console two separate engines
- Export adds notes a bar ahead by pausing the render. Scheduling a long loop all at once makes it many times slower, since every waiting note costs time
- Drawing with faint see-through ink comes out green on the canvas, because the browser rounds its colour. Use `tone()`, which mixes a solid one
