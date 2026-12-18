"use client";

import { SignOutButton } from "@clerk/nextjs";
import { AUTH_MODE } from "@/lib/auth/mode";
import { leaveTo } from "@/lib/client/api";

const className = "min-h-12 w-full border-b border-line text-left text-[16px] text-ink";

export function SignOut() {
  if (AUTH_MODE === "clerk") {
    return (
      <SignOutButton redirectUrl="/sign-in">
        <button type="button" className={className}>
          Sign out
        </button>
      </SignOutButton>
    );
  }
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        await fetch("/api/dev/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        leaveTo("/sign-in");
      }}
    >
      Sign out
    </button>
  );
}
