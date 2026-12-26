import { useState, useRef, useCallback, useEffect } from "react";
import type { PatternState } from "./types";
import { engine } from "./audio-context";
import { scheduleStep, stepSeconds, swingFraction } from "./schedule";

const SCHEDULE_AHEAD_TIME = 0.1; // seconds to schedule ahead
const LOOKAHEAD_MS = 25; // how often to check (ms)

interface SequencerResult {
  isPlaying: boolean;
  isPlayingRef: React.RefObject<boolean>;
  currentStep: number;
  currentStepRef: React.RefObject<number>;
  beatPulse: number;
  handlePlay: () => Promise<void>;
  handleStop: () => void;
}

export function useSequencer(
  pattern: PatternState,
): SequencerResult {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentStep, setCurrentStep] = useState(-1);
  const [beatPulse, setBeatPulse] = useState(0);

  const patternRef = useRef(pattern);
  const isPlayingRef = useRef(false);
  const stepRef = useRef(-1);
  const gridTimeRef = useRef(0); // when the next step falls on the straight grid, before swing
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const beatPulseRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const rafScheduled = useRef(false);

  // Keep pattern ref in sync
  useEffect(() => {
    patternRef.current = pattern;
  }, [pattern]);

  const scheduler = useCallback(() => {
    if (!isPlayingRef.current) return;
    const p = patternRef.current;

    while (true) {
      const step = stepRef.current + 1; // never wraps: each ring wraps it at its own length
      const stepLength = stepSeconds(p);
      const time = gridTimeRef.current + swingFraction(p, step) * stepLength;
      if (time >= engine.currentTime + SCHEDULE_AHEAD_TIME) break;
      stepRef.current = step;

      scheduleStep(engine, p, step, time);

      // Batch visual updates to animation frame rate to avoid per-step re-renders
      const pulse = step % 4 === 0 ? 1 : 0.3;
      beatPulseRef.current = pulse;
      if (!rafScheduled.current) {
        rafScheduled.current = true;
        rafRef.current = requestAnimationFrame(() => {
          rafScheduled.current = false;
          setCurrentStep(stepRef.current);
          setBeatPulse(beatPulseRef.current);
        });
      }

      gridTimeRef.current += stepLength;
    }
  }, []);

  const handlePlay = useCallback(async () => {
    await engine.init();
    await engine.resume();
    engine.updateSurrealParams(patternRef.current.surreal);
    engine.setMasterVolume(patternRef.current.masterVolume);
    isPlayingRef.current = true;
    stepRef.current = -1;
    gridTimeRef.current = engine.currentTime + 0.05; // the first check comes 25ms from now; don't start late
    setIsPlaying(true);
    if (timerRef.current) clearInterval(timerRef.current); // play pressed twice before audio woke up
    timerRef.current = setInterval(scheduler, LOOKAHEAD_MS);
    console.log("Sequencer: playback started, tempo:", patternRef.current.tempo);
  }, [scheduler]);

  const handleStop = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    stepRef.current = -1;
    setCurrentStep(-1);
    setBeatPulse(0);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      rafScheduled.current = false;
    }
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return { isPlaying, isPlayingRef, currentStep, currentStepRef: stepRef, beatPulse, handlePlay, handleStop };
}
