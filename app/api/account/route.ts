import { deleteAccount } from "@/db/queries/account";
import { requireUserId } from "@/lib/auth/server";
import { AUTH_MODE } from "@/lib/auth/mode";
import { getDeps } from "@/lib/server/deps";
import { json, route } from "@/lib/server/http";

/** Deletes everything this user has stored: notes, reminders, folders and audio. */
export const DELETE = route(async () => {
  const userId = await requireUserId();
  const { db, store } = await getDeps();
  const audio = await deleteAccount(db, userId);
  await store.remove(audio);
  if (AUTH_MODE === "clerk") {
    // Remove the sign-in account as well, so no personal data is left behind.
    const { clerkClient } = await import("@clerk/nextjs/server");
    await (await clerkClient()).users.deleteUser(userId);
  }
  return json({ ok: true });
});
