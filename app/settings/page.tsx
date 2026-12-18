"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ScreenHeader } from "@/components/screen-header";
import { SignOut } from "@/components/sign-out";
import { api, leaveTo } from "@/lib/client/api";
import { useHomeScreenHint } from "@/lib/client/device";

type Me = { usage: { usedSeconds: number; limitSeconds: number; blocked: string | null } };

const row = "flex min-h-12 w-full items-center border-b border-line text-left text-[16px] text-ink";

export default function SettingsPage() {
  const { data } = useSWR<Me>("/api/me");
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const homeScreenHint = useHomeScreenHint();

  const usedMinutes = data ? Math.round(data.usage.usedSeconds / 60) : 0;
  const limitMinutes = data ? Math.round(data.usage.limitSeconds / 60) : 0;
  const share = data && data.usage.limitSeconds > 0 ? Math.min(1, data.usage.usedSeconds / data.usage.limitSeconds) : 0;

  async function deleteAccount() {
    setDeleting(true);
    setFailed(false);
    try {
      await api("/api/account", { method: "DELETE" });
      indexedDB.deleteDatabase("ideaguru-recorder");
      localStorage.clear();
      leaveTo("/sign-in");
    } catch {
      setDeleting(false);
      setFailed(true);
    }
  }

  return (
    <main className="screen mx-auto flex max-w-2xl flex-col">
      <ScreenHeader title="Account" />
      <div className="flex flex-col gap-10 px-6 pb-12 pt-4">
        <section aria-label="Recording time this month">
          <p className="text-[13px] uppercase tracking-[0.14em] text-ink-soft">This month</p>
          <p className="mt-2 text-[28px] font-light tracking-tight text-ink" data-testid="usage">
            {data ? `${usedMinutes} of ${limitMinutes} minutes` : " "}
          </p>
          <div className="mt-4 h-1 overflow-hidden rounded-full bg-sand-deep" role="presentation">
            <div className="h-full rounded-full bg-ink-soft transition-[width] duration-700" style={{ width: `${share * 100}%` }} />
          </div>
          {data?.usage.blocked === "user_limit" ? (
            <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">
              You have used this month&apos;s recording time. New recordings stay on your device and are sent when the month turns.
            </p>
          ) : null}
          {data?.usage.blocked === "global_limit" ? (
            <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">
              Ideaguru has reached its capacity for this month. New recordings stay on your device and are sent as soon as there is room.
            </p>
          ) : null}
        </section>

        {homeScreenHint ? (
          <section aria-label="Add to Home Screen" data-testid="home-screen-hint">
            <p className="text-[13px] uppercase tracking-[0.14em] text-ink-soft">On your iPhone</p>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">
              Tap Share, then Add to Home Screen. Ideaguru then opens like an app, straight to the button.
            </p>
          </section>
        ) : null}

        <section>
          <SignOut />
          <a href="/api/account/export" className={row}>
            Download my notes
          </a>
          <Link href="/privacy" className={row}>
            Privacy
          </Link>
        </section>

        <section>
          {confirm ? (
            <div className="fade flex flex-col gap-4">
              <p className="text-[15px] leading-relaxed text-ink-soft">
                This permanently deletes your account, every note, reminder, folder and audio recording. It cannot be undone.
              </p>
              <div className="flex gap-6 text-[16px]">
                <button type="button" disabled={deleting} onClick={() => void deleteAccount()} className="min-h-11 text-clay disabled:opacity-50">
                  {deleting ? "Deleting" : "Delete everything"}
                </button>
                <button type="button" disabled={deleting} onClick={() => setConfirm(false)} className="min-h-11 text-ink-soft">
                  Keep my account
                </button>
              </div>
              {failed ? <p className="text-[14px] text-clay">That did not work. Please try again.</p> : null}
            </div>
          ) : (
            <button type="button" onClick={() => setConfirm(true)} className="min-h-11 text-[15px] text-ink-soft hover:text-ink">
              Delete my account
            </button>
          )}
        </section>
      </div>
    </main>
  );
}
