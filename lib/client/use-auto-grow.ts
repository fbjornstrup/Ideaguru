import { useLayoutEffect, type RefObject } from "react";

/**
 * Makes a text box as tall as its text. Newer browsers do this with one line
 * of CSS (`field-sizing: content`); iPhones that are not on the newest iOS do
 * not have it, so there the height is set by hand.
 */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || CSS.supports("field-sizing", "content")) return;
    const grow = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    grow();
    // Turning the phone changes the line breaks.
    window.addEventListener("resize", grow);
    return () => window.removeEventListener("resize", grow);
  }, [ref, value]);
}
