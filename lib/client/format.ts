import type { EntryType } from "./types";

export const TYPE_LABELS: Record<EntryType, string> = {
  idea: "Idea",
  meeting: "Meeting",
  task: "To-do",
  book: "Learning",
  business: "Business",
  personal: "Personal",
  note: "Note",
};

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function dayDifference(date: Date, now: Date) {
  return Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const dayYearFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

/** "Today 14:05", "Yesterday", "Mon 14 Dec", "3 Mar 2025". */
export function formatWhen(iso: string, now = new Date()) {
  const date = new Date(iso);
  const days = dayDifference(date, now);
  if (days === 0) return `Today ${timeFormat.format(date)}`;
  if (days === -1) return "Yesterday";
  if (date.getFullYear() !== now.getFullYear()) return dayYearFormat.format(date);
  return dayFormat.format(date);
}

/** For reminders: when it is due, and whether that moment has passed. */
export function formatDue(iso: string, hasTime: boolean, now = new Date()) {
  const date = new Date(iso);
  const days = dayDifference(date, now);
  const time = hasTime ? ` ${timeFormat.format(date)}` : "";
  let label: string;
  if (days === 0) label = `Today${time}`;
  else if (days === 1) label = `Tomorrow${time}`;
  else if (days === -1) label = `Yesterday${time}`;
  else label = `${(date.getFullYear() === now.getFullYear() ? dayFormat : dayYearFormat).format(date)}${time}`;
  const overdue = hasTime ? date.getTime() < now.getTime() : days < 0;
  return { label, overdue };
}

export function formatDuration(ms: number) {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total} sec`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
