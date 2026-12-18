import { cookies } from "next/headers";
import { HttpError } from "@/lib/server/http";
import { AUTH_MODE, DEV_USER_COOKIE } from "./mode";

function assertDevModeIsLocal() {
  if (process.env.VERCEL) {
    throw new Error("NEXT_PUBLIC_AUTH_MODE=dev is not allowed on a deployed site.");
  }
}

/** The signed-in user's id, or null. Accepts Clerk session cookies and bearer tokens. */
export async function getUserId(): Promise<string | null> {
  if (AUTH_MODE === "dev") {
    assertDevModeIsLocal();
    const value = (await cookies()).get(DEV_USER_COOKIE)?.value;
    return value && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? `dev_${value}` : null;
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  return userId;
}

export async function requireUserId(): Promise<string> {
  const userId = await getUserId();
  if (!userId) throw new HttpError(401, "unauthorized", "Please sign in.");
  return userId;
}
