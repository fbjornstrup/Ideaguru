import Link from "next/link";
import { SignInPanel } from "@/components/sign-in-panel";

export const metadata = { title: "Create account · Ideaguru" };

export default function Page() {
  return (
    <main className="screen flex flex-col">
      <div className="flex flex-1 flex-col items-center justify-center gap-10 px-6 py-10">
        <div className="flex flex-col items-center gap-5 text-center">
          <span className="text-[11px] font-medium uppercase tracking-[0.42em] text-ink-faint">Ideaguru</span>
          <h1 className="max-w-[16rem] text-[26px] font-light leading-tight tracking-tight text-ink">
            One button. Speak, and your thoughts sort themselves.
          </h1>
        </div>
        <SignInPanel mode="sign-up" />
        <Link href="/privacy" className="inline-flex min-h-11 items-center text-[13px] text-ink-soft underline underline-offset-4">
          How your recordings are handled
        </Link>
      </div>
    </main>
  );
}
