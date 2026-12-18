import Link from "next/link";
import type { ReactNode } from "react";
import { BackIcon } from "./icons";

/** The quiet bar at the top of every screen except home. */
export function ScreenHeader({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <header className="flex h-14 items-center justify-between px-3">
      <Link
        href="/"
        aria-label="Back to the record button"
        className="grid h-11 w-11 place-items-center rounded-full text-ink-soft transition-colors hover:text-ink"
      >
        <BackIcon />
      </Link>
      <h1 className="text-[15px] font-medium tracking-wide text-ink">{title}</h1>
      <div className="grid h-11 w-11 place-items-center">{right}</div>
    </header>
  );
}
