import { expect, type BrowserContext, type Page } from "@playwright/test";

let counter = 0;

/** A user name nobody has used before, so every test starts with an empty account. */
export function freshUser(label: string) {
  counter += 1;
  return `${label}-${Date.now().toString(36)}-${counter}`;
}

export async function signIn(context: BrowserContext, user: string) {
  const response = await context.request.post("/api/dev/login", { data: { user } });
  expect(response.ok()).toBe(true);
}

/** Decides what the next recording "says" (the AI is a stand-in during tests). */
export async function nextRecordingSays(context: BrowserContext, text: string) {
  const response = await context.request.post("/api/dev/fake-transcript", { data: { text } });
  expect(response.ok()).toBe(true);
}

export async function forgetQueuedTranscripts(context: BrowserContext) {
  await context.request.delete("/api/dev/fake-transcript");
}

async function buttonCentre(page: Page) {
  const box = await page.getByTestId("record-button").boundingBox();
  if (!box) throw new Error("The record button is not on screen.");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A quick press and release. */
export async function tap(page: Page) {
  const { x, y } = await buttonCentre(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
}

/** Tap to start, wait, tap to stop. */
export async function recordByTapping(page: Page, ms = 1300) {
  await tap(page);
  await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
  await page.waitForTimeout(ms);
  await tap(page);
  await expect(page.getByTestId("hint")).toHaveText("Saved");
}

/** Press, keep the finger down while talking, let go. */
export async function recordByHolding(page: Page, ms = 1300) {
  const { x, y } = await buttonCentre(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByTestId("timer")).toHaveText(/\d:\d\d/);
  await page.waitForTimeout(ms);
  await page.mouse.up();
  await expect(page.getByTestId("hint")).toHaveText("Saved");
}

/** Says one thing into the app and waits until it has become notes. */
export async function recordNote(page: Page, text: string) {
  await nextRecordingSays(page.context(), text);
  if (!new URL(page.url()).pathname.match(/^\/$/)) await page.goto("/");
  await recordByTapping(page);
  await expect(page.getByTestId("sync")).toHaveCount(0);
}

export async function openNotes(page: Page) {
  await page.goto("/notes");
  await expect(page.getByRole("tab", { name: /Inbox/ })).toBeVisible();
}

export type ApiEntry = { id: string; title: string; type: string; folderId: string | null };

export async function listInbox(context: BrowserContext): Promise<ApiEntry[]> {
  const response = await context.request.get("/api/entries?folder=inbox");
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { entries: ApiEntry[] }).entries;
}
