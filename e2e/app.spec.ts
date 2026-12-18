import { expect, test } from "@playwright/test";
import {
  forgetQueuedTranscripts,
  freshUser,
  listInbox,
  nextRecordingSays,
  openNotes,
  recordByHolding,
  recordByTapping,
  recordNote,
  signIn,
  tap,
} from "./helpers";

test.beforeEach(async ({ context }) => {
  await forgetQueuedTranscripts(context);
});

test.describe("signing in", () => {
  test("a visitor who is not signed in is sent to sign-in", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/notes");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("the privacy page is open to everyone", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { name: "Privacy" })).toBeVisible();
  });

  test("signed-in data cannot be fetched without signing in", async ({ request }) => {
    for (const path of ["/api/me", "/api/entries", "/api/reminders", "/api/folders", "/api/recordings", "/api/account/export"]) {
      expect((await request.get(path)).status(), path).toBe(401);
    }
  });
});

test.describe("the button", () => {
  test.beforeEach(async ({ context, page }) => {
    await signIn(context, freshUser("button"));
    await page.goto("/");
    await expect(page.getByTestId("hint")).toHaveText("Hold to talk, or tap to start");
  });

  test("hold to talk: records while held, stops on release", async ({ page, context }) => {
    await nextRecordingSays(context, "I had an idea about a calmer inbox for busy people.");
    await recordByHolding(page);
    await expect(page.getByTestId("timer")).toHaveText("");
    await openNotes(page);
    await expect(page.getByTestId("entry-row")).toHaveCount(1);
    await expect(page.getByTestId("entry-row")).toContainText("I had an idea about a calmer");
    await expect(page.getByTestId("entry-row")).toContainText("Idea");
  });

  test("tap to start, tap again to stop", async ({ page, context }) => {
    await nextRecordingSays(context, "The client asked about pricing for next year.");
    await tap(page);
    await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
    await expect(page.getByTestId("timer")).toHaveText(/0:0[1-9]/);
    await expect(page.locator("nav")).toHaveCSS("opacity", "0");
    await tap(page);
    await expect(page.getByTestId("hint")).toHaveText("Saved");
    await openNotes(page);
    await expect(page.getByTestId("entry-row")).toContainText("The client asked about pricing");
    await expect(page.getByTestId("entry-row")).toContainText("Business");
  });

  test("works from the keyboard", async ({ page, context }) => {
    await nextRecordingSays(context, "A note made without touching the screen.");
    await page.getByTestId("record-button").focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
    await page.waitForTimeout(1200);
    await page.keyboard.press("Space");
    await expect(page.getByTestId("hint")).toHaveText("Saved");
    await expect.poll(async () => (await listInbox(context)).length).toBe(1);
  });

  test("a long recording is sent in parts and becomes one note with all the words", async ({ page, context }) => {
    await page.addInitScript(() => {
      (globalThis as { __ideaguruSegmentMs?: number }).__ideaguruSegmentMs = 1500;
    });
    await page.reload();
    for (const word of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]) {
      await nextRecordingSays(context, `The ${word} part of the talk.`);
    }
    await recordByTapping(page, 5200);
    await expect.poll(async () => (await listInbox(context)).length, { timeout: 20_000 }).toBe(1);
    const [entry] = await listInbox(context);
    const detail = (await (await context.request.get(`/api/entries/${entry.id}`)).json()) as {
      entry: { recording: { segmentCount: number; transcript: string } };
    };
    expect(detail.entry.recording.segmentCount).toBeGreaterThanOrEqual(3);
    expect(detail.entry.recording.transcript).toContain("alpha");
    expect(detail.entry.recording.transcript).toContain("bravo");
    expect(detail.entry.recording.transcript).toContain("charlie");
    // Every part can be fetched, whole or in slices (iPhones ask for slices).
    for (let part = 0; part < detail.entry.recording.segmentCount; part++) {
      const url = `/api/entries/${entry.id}/audio/${part}`;
      const audio = await context.request.get(url);
      expect(audio.status()).toBe(200);
      const size = (await audio.body()).byteLength;
      expect(size).toBeGreaterThan(200);
      const slice = await context.request.get(url, { headers: { range: "bytes=0-1" } });
      expect(slice.status()).toBe(206);
      expect(slice.headers()["content-range"]).toBe(`bytes 0-1/${size}`);
      expect((await slice.body()).byteLength).toBe(2);
      const beyond = await context.request.get(url, { headers: { range: `bytes=${size}-` } });
      expect(beyond.status()).toBe(416);
    }

    // The recording plays in the note, as one line running through all its parts.
    await openNotes(page);
    await page.getByTestId("entry-row").first().click();
    const player = page.getByTestId("audio-player");
    await expect(player).toContainText("0:00 / 0:05");
    await player.getByRole("button", { name: "Play recording" }).click();
    await expect(player.getByRole("button", { name: "Pause recording" })).toBeVisible();
    // It moves past the first part (1.5 seconds) without the listener doing anything.
    await expect(player).toContainText(/0:0[2-5] \/ 0:05/, { timeout: 15_000 });
    await player.getByRole("button", { name: "Pause recording" }).click();
    await expect(player.getByRole("button", { name: "Play recording" })).toBeVisible();
  });

  test("a recording made offline is kept and sent after reconnecting", async ({ page, context }) => {
    await nextRecordingSays(context, "A thought recorded in flight mode.");
    await context.setOffline(true);
    await recordByTapping(page);
    await expect(page.getByTestId("sync")).toHaveText("Offline. Kept safely on this device.");
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await context.setOffline(false);
    await expect(page.getByTestId("sync")).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(async () => (await listInbox(context)).map((entry) => entry.title)).toEqual(["A thought recorded in flight mode"]);
  });

  test("closing the app in the middle of a recording does not lose it", async ({ page, context }) => {
    await nextRecordingSays(context, "This recording was interrupted halfway.");
    await tap(page);
    await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
    await page.waitForTimeout(2600);
    await page.reload();
    await expect.poll(async () => (await listInbox(context)).map((entry) => entry.title), { timeout: 20_000 }).toEqual([
      "This recording was interrupted halfway",
    ]);
  });
});

test.describe("notes", () => {
  test.beforeEach(async ({ context, page }) => {
    await signIn(context, freshUser("notes"));
    await page.goto("/");
  });

  test("one recording about two things becomes two notes, and the reminder gets its date", async ({ page }) => {
    await recordNote(
      page,
      "We had a meeting with the supplier and we agreed on a twelve percent discount. Separately, remind me to call Peter tomorrow at 3pm.",
    );
    await openNotes(page);
    await expect(page.getByTestId("entry-row")).toHaveCount(2);
    await expect(page.getByTestId("entry-row").filter({ hasText: "Meeting" })).toContainText("supplier");

    await page.getByRole("tab", { name: /Reminders/ }).click();
    const reminder = page.getByTestId("reminders-open").getByRole("listitem");
    await expect(reminder).toHaveCount(1);
    await expect(reminder).toContainText("Call Peter");
    await expect(reminder).toContainText(/Tomorrow.*3(:00)?\s?PM/i);

    await reminder.getByRole("checkbox").click();
    await expect(page.getByTestId("reminders-open").getByRole("listitem")).toHaveCount(0);
    await expect(page.getByText("All done.")).toBeVisible();
  });

  test("a note opens with its text, can be renamed, moved by hand and deleted", async ({ page }) => {
    await recordNote(page, "In the book Deep Work the author says focus is a skill.");
    await openNotes(page);
    await page.getByTestId("entry-row").click();
    const detail = page.getByTestId("entry-detail");
    await expect(detail).toContainText("focus is a skill");
    await expect(page.getByTestId("entry-folder")).toHaveText("Inbox (not filed yet)");

    await detail.getByLabel("Title").fill("Deep Work takeaways");
    await detail.getByLabel("Title").blur();
    await page.getByTestId("entry-folder").click();
    await page.getByRole("dialog").getByRole("button", { name: "Books and learning" }).click();
    await expect(page.getByTestId("entry-folder")).toHaveText("Books and learning");

    await page.getByRole("button", { name: "Close note" }).click();
    await expect(page.getByTestId("entry-row")).toHaveCount(0);
    await page.getByRole("tab", { name: /Folders/ }).click();
    await page.getByTestId("folder-row").filter({ hasText: "Books and learning" }).click();
    await expect(page.getByTestId("folder-title")).toHaveText("Books and learning");
    await expect(page.getByTestId("entry-row")).toContainText("Deep Work takeaways");

    await page.getByTestId("entry-row").click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete note" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByTestId("entry-row")).toHaveCount(0);
  });

  test("search finds a note by its words", async ({ page }) => {
    await recordNote(page, "The kids want to visit the aquarium during the holiday.");
    await recordNote(page, "Revenue from the new client grew this quarter.");
    await openNotes(page);
    await page.getByPlaceholder("Search your notes").fill("aquarium");
    await expect(page.getByTestId("search-results").getByTestId("entry-row")).toHaveCount(1);
    await expect(page.getByTestId("search-results")).toContainText("aquarium");
  });
});

test.describe("organize", () => {
  test("files everything into folders, creates a project folder, and can be undone", async ({ page, context }) => {
    await signIn(context, freshUser("organize"));
    await page.goto("/");
    await recordNote(page, "What if project Lighthouse had a weekly summary. It is an idea worth testing.");
    await recordNote(page, "In the book Atomic Habits the author says small steps add up.");
    await recordNote(page, "The client asked about pricing and the invoice for March.");

    await openNotes(page);
    await expect(page.getByTestId("entry-row")).toHaveCount(3);
    await page.getByTestId("organize-button").click();
    await expect(page.getByTestId("organize-message")).toContainText("Filed 3 notes");
    await expect(page.getByTestId("inbox-list").getByTestId("entry-row")).toHaveCount(0);

    await page.getByRole("tab", { name: /Folders/ }).click();
    const lighthouse = page.getByTestId("folder-row").filter({ hasText: "Lighthouse" });
    await expect(lighthouse).toBeVisible();
    await expect(page.getByTestId("folder-row").filter({ hasText: "Books and learning" })).toContainText("1");
    await expect(page.getByTestId("folder-row").filter({ hasText: "Business" })).toContainText("1");
    await lighthouse.click();
    await expect(page.getByTestId("entry-row")).toContainText("Lighthouse");

    // Undo survives a reload.
    await page.reload();
    await page.getByTestId("organize-undo").click();
    await expect(page.getByTestId("organize-message")).toContainText("Put back in the inbox.");
    await expect(page.getByTestId("inbox-list").getByTestId("entry-row")).toHaveCount(3);
    await page.getByRole("tab", { name: /Folders/ }).click();
    await expect(page.getByTestId("folder-row").filter({ hasText: "Lighthouse" })).toHaveCount(0);
  });
});

test.describe("chat", () => {
  test("answers from the notes and links to the note it used", async ({ page, context }) => {
    await signIn(context, freshUser("chat"));
    await page.goto("/");
    await recordNote(page, "At the supplier meeting we agreed on a twelve percent discount.");
    await recordNote(page, "The kids want to visit the aquarium during the holiday.");

    await page.goto("/chat");
    await page.getByLabel("Ask about your notes").fill("What discount did we agree with the supplier?");
    await page.getByRole("button", { name: "Send" }).click();
    const answer = page.getByTestId("chat-answer").last();
    await expect(answer).toContainText("twelve percent discount");
    await expect(answer).not.toContainText("aquarium");
    await answer.getByTestId("chat-sources").getByRole("button").first().click();
    await expect(page.getByTestId("entry-detail")).toContainText("twelve percent discount");
    await page.getByRole("button", { name: "Close note" }).click();

    // A follow-up question in the same conversation links to the other note.
    await page.getByLabel("Ask about your notes").fill("Where do the kids want to go during the holiday?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByTestId("chat-answer")).toHaveCount(2);
    const followUp = page.getByTestId("chat-answer").last();
    await expect(followUp).toContainText("aquarium");
    await expect(followUp.getByTestId("chat-sources")).toHaveText(/^2/);
    await followUp.getByTestId("chat-sources").getByRole("button").first().click();
    await expect(page.getByTestId("entry-detail")).toContainText("aquarium");
  });

  test("says so when the notes hold nothing relevant", async ({ page, context }) => {
    await signIn(context, freshUser("chat-empty"));
    await page.goto("/chat");
    await page.getByLabel("Ask about your notes").fill("What is the plan for Tuesday?");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("chat-answer").last()).toContainText("could not find anything");
  });
});

test.describe("other people", () => {
  test("one person can never see another person's notes, audio, reminders or answers", async ({ browser }) => {
    const anna = await browser.newContext();
    const ben = await browser.newContext();
    try {
      await signIn(anna, freshUser("anna"));
      await signIn(ben, freshUser("ben"));

      const annaPage = await anna.newPage();
      await annaPage.goto("/");
      await recordNote(annaPage, "Secret: the merger with Northwind closes in May. Remind me to call the lawyer tomorrow.");
      const [secret] = await listInbox(anna);
      expect(secret).toBeTruthy();
      expect((await anna.request.get(`/api/entries/${secret.id}/audio/0`)).status()).toBe(200);
      const annaReminders = (await (await anna.request.get("/api/reminders")).json()) as { open: { id: string }[] };
      expect(annaReminders.open).toHaveLength(1);

      // Ben asks for Anna's things directly, by their exact ids.
      expect((await ben.request.get(`/api/entries/${secret.id}`)).status()).toBe(404);
      expect((await ben.request.get(`/api/entries/${secret.id}/audio/0`)).status()).toBe(404);
      expect((await ben.request.patch(`/api/entries/${secret.id}`, { data: { title: "Taken" } })).status()).toBe(404);
      expect((await ben.request.delete(`/api/entries/${secret.id}`)).status()).toBe(404);
      expect((await ben.request.patch(`/api/reminders/${annaReminders.open[0].id}`, { data: { done: true } })).status()).toBe(404);
      expect(await listInbox(ben)).toEqual([]);
      const search = (await (await ben.request.get("/api/entries?q=merger")).json()) as { entries: unknown[] };
      expect(search.entries).toEqual([]);
      const exported = await (await ben.request.get("/api/account/export")).text();
      expect(exported).not.toContain("Northwind");

      const benPage = await ben.newPage();
      await benPage.goto("/chat");
      await benPage.getByLabel("Ask about your notes").fill("When does the merger with Northwind close?");
      await benPage.keyboard.press("Enter");
      await expect(benPage.getByTestId("chat-answer").last()).toContainText("could not find anything");

      // And Anna's note is untouched.
      const still = (await (await anna.request.get(`/api/entries/${secret.id}`)).json()) as { entry: { title: string } };
      expect(still.entry.title).toContain("Secret");
    } finally {
      await anna.close();
      await ben.close();
    }
  });
});

test.describe("account", () => {
  test("shows this month's recording time, exports, and deletes everything on request", async ({ page, context }) => {
    const user = freshUser("account");
    await signIn(context, user);
    await page.goto("/");
    await recordNote(page, "A note that will be deleted with the account.");
    await expect.poll(async () => (await listInbox(context)).length).toBe(1);
    const [entry] = await listInbox(context);

    await page.goto("/settings");
    await expect(page.getByTestId("usage")).toHaveText(/\d+ of 300 minutes/);
    const exported = await (await context.request.get("/api/account/export")).text();
    expect(exported).toContain("A note that will be deleted");

    await page.getByRole("button", { name: "Delete my account" }).click();
    await page.getByRole("button", { name: "Delete everything" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    // Signing in again under the same name finds nothing left.
    await signIn(context, user);
    expect(await listInbox(context)).toEqual([]);
    expect((await context.request.get(`/api/entries/${entry.id}`)).status()).toBe(404);
    expect((await context.request.get(`/api/entries/${entry.id}/audio/0`)).status()).toBe(404);
  });
});
