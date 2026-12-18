import { useEffect, type RefObject } from "react";

/**
 * Keeps a full-height screen inside the part of the display that is actually
 * visible. When the on-screen keyboard opens, a phone does not shrink the page;
 * it covers the bottom of it. This writes the visible height to the CSS
 * variable `--visible-height` on the element, which the screen uses for its
 * own height, so a text box at the bottom sits just above the keyboard.
 */
export function useVisibleHeight(ref: RefObject<HTMLElement | null>, onChange?: () => void) {
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = ref.current;
    if (!viewport || !element) return;
    const apply = () => {
      // Pinch-zoom also changes the visible area; leave the layout alone then.
      if (Math.abs(viewport.scale - 1) > 0.01) return;
      element.style.setProperty("--visible-height", `${viewport.height}px`);
      // An iPhone scrolls the page up to reveal a focused text box. The screen
      // already fits above the keyboard, so put the page back.
      if (viewport.offsetTop > 0) window.scrollTo(0, 0);
      onChange?.();
    };
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
    };
  }, [ref, onChange]);
}
