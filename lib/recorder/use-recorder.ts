"use client";

import { useCallback, useSyncExternalStore } from "react";
import { getRecorderClient } from "./client";
import type { RecorderSnapshot } from "./controller";
import { initialButtonState, type ButtonEvent } from "./machine";
import type { UploaderStatus } from "./uploader";

const SERVER_SNAPSHOT: RecorderSnapshot = { phase: "idle", startedAt: null, message: null, savedCount: 0 };
const NO_STATUS: UploaderStatus = { unsynced: 0, blocked: null, needsSignIn: false };
const never = () => () => undefined;

/** Connects the big button to the microphone: hold to talk, or tap to start and stop. */
export function useRecorder() {
  const client = typeof window === "undefined" ? null : getRecorderClient();
  const snapshot = useSyncExternalStore(
    client?.controller.subscribe ?? never,
    client?.controller.getSnapshot ?? (() => SERVER_SNAPSHOT),
    () => SERVER_SNAPSHOT,
  );
  const button = useSyncExternalStore(
    client?.button.subscribe ?? never,
    client?.button.getState ?? (() => initialButtonState),
    () => initialButtonState,
  );
  const status = useSyncExternalStore(client?.onStatus ?? never, client?.getStatus ?? (() => NO_STATUS), () => NO_STATUS);

  const dispatch = useCallback((event: ButtonEvent) => client?.button.dispatch(event), [client]);

  return {
    snapshot,
    status,
    pressed: button.name === "pressed",
    latched: button.name === "latched",
    press: useCallback(() => dispatch({ type: "press", at: performance.now() }), [dispatch]),
    release: useCallback(() => dispatch({ type: "release", at: performance.now() }), [dispatch]),
    cancel: useCallback(() => dispatch({ type: "cancel" }), [dispatch]),
    onLevel: useCallback(
      (listener: (level: number) => void) => client?.controller.onLevel(listener) ?? (() => undefined),
      [client],
    ),
    clearMessage: useCallback(() => client?.controller.clearMessage(), [client]),
  };
}
