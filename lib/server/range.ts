/**
 * Reads a "Range: bytes=…" request header. Browsers ask for audio in slices
 * like this, and iPhones refuse to play audio from a server that ignores it.
 *
 * Returns the first and last byte to send, "whole" when the full file should
 * be sent, or "invalid" when the range lies outside the file.
 */
export function parseRange(header: string | null, size: number): { start: number; end: number } | "whole" | "invalid" {
  if (!header) return "whole";
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // Several ranges at once, or another unit: answer with the whole file, which is always allowed.
  if (!match || (match[1] === "" && match[2] === "")) return "whole";
  if (size === 0) return "invalid";
  if (match[1] === "") {
    // "bytes=-500" means the last 500 bytes.
    const suffix = Number(match[2]);
    if (suffix === 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size || start > end) return "invalid";
  return { start, end };
}
