"use client";

import { useEffect, useRef } from "react";
import type { RecorderPhase } from "@/lib/recorder/controller";

type Props = {
  phase: RecorderPhase;
  pressed: boolean;
  onPress: () => void;
  onRelease: () => void;
  onCancel: () => void;
  onLevel: (listener: (level: number) => void) => () => void;
};

/**
 * The one button. Hold it to record while you hold; tap it to start and tap
 * again to stop. It breathes at rest and moves gently with your voice.
 */
export function RecordButton({ phase, pressed, onPress, onRelease, onCancel, onLevel }: Props) {
  const stone = useRef<HTMLButtonElement>(null);
  const pointerDown = useRef(false);

  useEffect(
    () =>
      onLevel((level) => {
        stone.current?.style.setProperty("--level", level.toFixed(3));
      }),
    [onLevel],
  );

  const label =
    phase === "recording" ? "Stop recording" : phase === "saving" ? "Saving recording" : "Start recording";

  return (
    <div className="stone-wrap" data-phase={phase}>
      <span className="ripple" />
      <span className="ripple" />
      <span className="ripple" />
      <button
        ref={stone}
        type="button"
        className="stone"
        data-phase={phase}
        data-pressed={pressed}
        data-testid="record-button"
        aria-label={label}
        aria-pressed={phase === "recording"}
        disabled={phase === "saving"}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          pointerDown.current = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          onPress();
        }}
        onPointerUp={() => {
          if (!pointerDown.current) return;
          pointerDown.current = false;
          onRelease();
        }}
        onPointerCancel={() => {
          if (!pointerDown.current) return;
          pointerDown.current = false;
          onCancel();
        }}
        onKeyDown={(event) => {
          // From the keyboard the button is a simple toggle.
          if ((event.key === " " || event.key === "Enter") && !event.repeat) {
            event.preventDefault();
            onPress();
            onRelease();
          }
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <span className="stone-mark" />
      </button>
    </div>
  );
}
