"use client";

import { SignIn, SignUp } from "@clerk/nextjs";
import { useState } from "react";
import { AUTH_MODE } from "@/lib/auth/mode";
import { leaveTo } from "@/lib/client/api";

/** Colours that make the sign-in box feel like part of the app. */
const appearance = {
  variables: {
    colorPrimary: "#3a3732",
    colorBackground: "#f1ece2",
    colorForeground: "#3a3732",
    colorMutedForeground: "#645f57",
    colorInput: "#f7f3ea",
    colorInputForeground: "#3a3732",
    borderRadius: "14px",
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif',
  },
  elements: {
    cardBox: { boxShadow: "0 24px 48px -28px rgba(28,24,18,0.35)", maxWidth: "calc(100vw - 2rem)" },
    // An iPhone zooms the page when a text box has letters smaller than 16px.
    formFieldInput: { fontSize: "16px", minHeight: "44px" },
    formButtonPrimary: { fontSize: "16px", minHeight: "44px" },
    socialButtonsBlockButton: { minHeight: "44px" },
  },
};

/** Local development only: choose a test user. */
function DevSignIn() {
  const [name, setName] = useState("demo");
  return (
    <form
      className="flex w-full max-w-xs flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        await fetch("/api/dev/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ user: name }),
        });
        leaveTo("/");
      }}
    >
      <p className="text-center text-[13px] text-ink-soft">Development sign-in. Not available on the live site.</p>
      <input
        value={name}
        onChange={(event) => setName(event.target.value.replace(/[^a-zA-Z0-9_-]/g, ""))}
        aria-label="Test user name"
        className="h-12 rounded-full bg-surface px-5 text-center text-[16px] text-ink outline-none"
      />
      <button type="submit" className="h-12 rounded-full bg-ink text-[16px] text-sand">
        Continue
      </button>
    </form>
  );
}

export function SignInPanel({ mode }: { mode: "sign-in" | "sign-up" }) {
  if (AUTH_MODE === "dev") return <DevSignIn />;
  return mode === "sign-in" ? (
    <SignIn routing="hash" signUpUrl="/sign-up" fallbackRedirectUrl="/" appearance={appearance} />
  ) : (
    <SignUp routing="hash" signInUrl="/sign-in" fallbackRedirectUrl="/" appearance={appearance} />
  );
}
