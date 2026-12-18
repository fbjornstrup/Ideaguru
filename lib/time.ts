/** Small date helpers that respect the user's own timezone, without a date library. */

function partsIn(timezone: string, date: Date) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "long",
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) parts[part.type] = part.value;
  return parts;
}

export function isValidTimezone(timezone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** "2026-12-18T14:05" as the clock on the user's wall showed it. */
export function toLocalString(date: Date, timezone: string) {
  const p = partsIn(timezone, date);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function weekdayIn(date: Date, timezone: string) {
  return partsIn(timezone, date).weekday;
}

/**
 * Turns a wall-clock time in a timezone into the real instant.
 * Accepts "YYYY-MM-DD" (taken as 09:00 that day) or "YYYY-MM-DDTHH:MM".
 */
export function localToUtc(local: string, timezone: string): { date: Date; hasTime: boolean } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(local.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const hasTime = hour !== undefined;
  const wanted = Date.UTC(+year, +month - 1, +day, hasTime ? +hour : 9, hasTime ? +minute : 0);
  if (Number.isNaN(wanted)) return null;
  // Start by pretending the wall time is UTC, then correct by the zone's offset. Twice,
  // so the answer is right on days when the clocks change.
  let guess = wanted;
  for (let pass = 0; pass < 2; pass++) {
    const p = partsIn(timezone, new Date(guess));
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    guess += wanted - shown;
  }
  return { date: new Date(guess), hasTime };
}
