/**
 * The whole behaviour of the big button, with no browser code in it:
 *
 *   hold  → records while held, stops on release
 *   tap   → starts recording, next tap stops
 *
 * A press counts as a hold when the finger stays down for HOLD_MS after the
 * microphone has actually started. Anything shorter is a tap.
 */
export const HOLD_MS = 500;

export type ButtonState =
  | { name: "idle" }
  /** Finger is down; we do not know yet whether this is a hold or a tap. */
  | { name: "pressed"; pressedAt: number; startedAt: number | null }
  /** Recording continues with the finger lifted; the next press stops it. */
  | { name: "latched" };

export type ButtonEvent =
  | { type: "press"; at: number }
  | { type: "release"; at: number }
  /** The finger was lost without a clean release (permission dialog, scroll, app switch). */
  | { type: "cancel" }
  /** The microphone is live. */
  | { type: "started"; at: number }
  /** The recording ended by itself or could not start. */
  | { type: "ended" };

export type ButtonEffect = "start" | "stop" | null;

export const initialButtonState: ButtonState = { name: "idle" };

export function transition(
  state: ButtonState,
  event: ButtonEvent,
): { state: ButtonState; effect: ButtonEffect } {
  switch (state.name) {
    case "idle":
      if (event.type === "press") {
        return { state: { name: "pressed", pressedAt: event.at, startedAt: null }, effect: "start" };
      }
      return { state, effect: null };

    case "pressed":
      switch (event.type) {
        case "started":
          return { state: { ...state, startedAt: event.at }, effect: null };
        case "release": {
          // Released before the microphone was live (for example while the
          // permission dialog was open): never stop, keep recording.
          if (state.startedAt === null) return { state: { name: "latched" }, effect: null };
          const heldFor = event.at - Math.max(state.pressedAt, state.startedAt);
          if (heldFor >= HOLD_MS) return { state: { name: "idle" }, effect: "stop" };
          return { state: { name: "latched" }, effect: null };
        }
        case "cancel":
          // Losing the finger must never throw a recording away.
          return { state: { name: "latched" }, effect: null };
        case "ended":
          return { state: { name: "idle" }, effect: null };
        default:
          return { state, effect: null };
      }

    case "latched":
      if (event.type === "press") return { state: { name: "idle" }, effect: "stop" };
      if (event.type === "ended") return { state: { name: "idle" }, effect: null };
      return { state, effect: null };
  }
}
