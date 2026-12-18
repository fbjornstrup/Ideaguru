import { useSyncExternalStore } from "react";

/** True on an iPhone or iPad where the app runs in the browser and is not yet on the home screen. */
function canBeAddedToHomeScreen() {
  const iOS =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    // An iPad says it is a Mac; a Mac has no touch screen.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches;
  return iOS && !installed;
}

const never = () => () => undefined;

/** Whether to show how to put the app on the home screen. Always false while the page is first drawn. */
export function useHomeScreenHint() {
  return useSyncExternalStore(never, canBeAddedToHomeScreen, () => false);
}
