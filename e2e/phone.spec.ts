import { expect, test, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import { forgetQueuedTranscripts, freshUser, listInbox, nextRecordingSays, openNotes, signIn } from "./helpers";

/**
 * The app as a phone sees it: a touch screen, an iPhone-sized display and an
 * iPhone's browser name. The button is pressed with a simulated finger, not a
 * mouse, and every screen is measured against three rules a thumb cares about:
 * nothing scrolls sideways, everything tappable is at least 44 px, and no text
 * field has letters under 16 px (an iPhone zooms the page in on smaller ones).
 */

test.beforeEach(async ({ context }) => {
  await forgetQueuedTranscripts(context);
});

// ---------------------------------------------------------------- the finger

const sessions = new WeakMap<Page, CDPSession>();

async function devtools(page: Page) {
  let session = sessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  return session;
}

async function buttonCentre(page: Page) {
  const box = await page.getByTestId("record-button").boundingBox();
  if (!box) throw new Error("The record button is not on screen.");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

async function fingerDown(page: Page) {
  const point = await buttonCentre(page);
  await (await devtools(page)).send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
}

async function fingerUp(page: Page) {
  await (await devtools(page)).send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** The phone takes the touch away: a call comes in, a system sheet opens, the edge swipe wins. */
async function fingerLost(page: Page) {
  await (await devtools(page)).send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
}

async function fingerTap(page: Page) {
  await fingerDown(page);
  await page.waitForTimeout(70);
  await fingerUp(page);
}

async function recordWithTaps(page: Page, text: string) {
  await nextRecordingSays(page.context(), text);
  if (new URL(page.url()).pathname !== "/") await page.goto("/");
  await fingerTap(page);
  await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
  await page.waitForTimeout(1300);
  await fingerTap(page);
  await expect(page.getByTestId("hint")).toHaveText("Saved");
  await expect(page.getByTestId("sync")).toHaveCount(0);
}

// ------------------------------------------------------------ the three rules

type Rules = { exactWidth?: boolean };

/** Measures the screen that is showing and returns everything a thumb would trip over. */
async function problemsOnScreen(page: Page, rules: Rules = {}) {
  return page.evaluate(({ exactWidth }) => {
    const found: string[] = [];
    const name = (element: Element) => {
      const label = element.getAttribute("aria-label") ?? element.getAttribute("placeholder") ?? element.textContent ?? "";
      return `<${element.tagName.toLowerCase()}> "${label.trim().slice(0, 40)}"`;
    };

    const page = document.documentElement;
    if (page.scrollWidth > window.innerWidth) found.push(`the page scrolls sideways (${page.scrollWidth} px wide on a ${window.innerWidth} px screen)`);

    // With a note open, only the note can be touched; the list behind it is covered.
    const scope: ParentNode = document.querySelector('[role="dialog"][aria-modal="true"]') ?? document;
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    };

    for (const element of scope.querySelectorAll('button, a[href], input, textarea, select, [role="checkbox"], [role="tab"], [role="button"]')) {
      if (!shown(element)) continue;
      const box = element.getBoundingClientRect();
      // A number inside a sentence is not the target; the row under the answer is.
      if (!element.closest("[data-inline-chip]") && (box.width < 43.5 || box.height < 43.5)) {
        found.push(`too small to tap: ${name(element)} is ${Math.round(box.width)} by ${Math.round(box.height)} px`);
      }
      if (box.left < -0.5 || box.right > window.innerWidth + 0.5) {
        found.push(`off the side of the screen: ${name(element)} spans ${Math.round(box.left)} to ${Math.round(box.right)} px`);
      }
    }

    for (const element of scope.querySelectorAll<HTMLElement>('input:not([type="range"]):not([type="checkbox"]):not([type="hidden"]), textarea, select')) {
      if (!shown(element)) continue;
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      if (size < 16) found.push(`an iPhone zooms in on this field: ${name(element)} has ${size} px letters`);
    }

    for (const element of scope.querySelectorAll("textarea")) {
      if (!shown(element)) continue;
      if (element.scrollHeight > element.clientHeight + 2) {
        found.push(`text is cut off: ${name(element)} needs ${element.scrollHeight} px and has ${element.clientHeight} px`);
      }
    }

    if (exactWidth) {
      for (const element of scope.querySelectorAll("h1, h2, p, li")) {
        if (!shown(element)) continue;
        const box = element.getBoundingClientRect();
        if (box.right > window.innerWidth + 0.5) found.push(`text runs off the screen: ${name(element)} ends at ${Math.round(box.right)} px`);
        // Words need air on both sides; a screen without its margin reads as broken.
        if (box.left < 12 || box.right > window.innerWidth - 12) {
          found.push(`text touches the edge of the screen: ${name(element)} spans ${Math.round(box.left)} to ${Math.round(box.right)} px`);
        }
      }
    }
    return found;
  }, rules);
}

async function expectComfortable(page: Page, screen: string) {
  // Entrance animations fade things in; measure once they have settled.
  await page.waitForTimeout(350);
  expect(await problemsOnScreen(page, { exactWidth: true }), screen).toEqual([]);
}

// ------------------------------------------------------------------ the button

test.describe("the button under a finger", () => {
  test.beforeEach(async ({ context, page }) => {
    await signIn(context, freshUser("finger"));
    await page.goto("/");
  });

  test("holding a finger on it records, lifting the finger stops", async ({ page, context }) => {
    await nextRecordingSays(context, "A thought spoken with a finger held.");
    await fingerDown(page);
    await expect(page.getByTestId("timer")).toHaveText(/\d:\d\d/);
    await page.waitForTimeout(1400);
    await expect(page.getByTestId("record-button")).toHaveAttribute("aria-pressed", "true");
    await fingerUp(page);
    await expect(page.getByTestId("hint")).toHaveText("Saved");
    await expect.poll(async () => (await listInbox(context)).map((entry) => entry.title)).toEqual([
      "A thought spoken with a finger held",
    ]);

    // A long press must not select text, open the copy menu or scroll the page.
    const button = page.getByTestId("record-button");
    await expect(button).toHaveCSS("touch-action", "none");
    await expect(button).toHaveCSS("user-select", "none");
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  });

  test("a tap starts, a second tap stops", async ({ page, context }) => {
    await nextRecordingSays(context, "Started and stopped with two taps.");
    await fingerTap(page);
    await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
    await expect(page.getByTestId("timer")).toHaveText(/0:0[1-9]/);
    await fingerTap(page);
    await expect(page.getByTestId("hint")).toHaveText("Saved");
    await expect.poll(async () => (await listInbox(context)).map((entry) => entry.title)).toEqual([
      "Started and stopped with two taps",
    ]);
  });

  test("a finger the phone takes away keeps the recording going, and the next tap stops it", async ({ page, context }) => {
    await nextRecordingSays(context, "A thought that survived an interruption.");
    await fingerDown(page);
    await expect(page.getByTestId("timer")).toHaveText(/\d:\d\d/);
    await fingerLost(page);
    // Nothing is thrown away: it carries on as if it had been started with a tap.
    await expect(page.getByTestId("hint")).toHaveText("Tap to stop");
    await page.waitForTimeout(1300);
    await expect(page.getByTestId("record-button")).toHaveAttribute("aria-pressed", "true");
    await fingerTap(page);
    await expect(page.getByTestId("hint")).toHaveText("Saved");
    await expect.poll(async () => (await listInbox(context)).map((entry) => entry.title)).toEqual([
      "A thought that survived an interruption",
    ]);
  });

  test("a double tap does not zoom the page", async ({ page }) => {
    await expect(page.locator("body")).toHaveCSS("touch-action", "manipulation");
    await page.goto("/settings");
    const row = page.getByRole("link", { name: "Privacy" });
    const box = (await row.boundingBox())!;
    // Tap twice quickly on plain text next to the links.
    await page.touchscreen.tap(box.x + 4, box.y - 30);
    await page.touchscreen.tap(box.x + 4, box.y - 30);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
  });

  test("records in the iPhone's own audio format and plays it back", async ({ page, context }) => {
    await recordWithTaps(page, "A thought recorded the way an iPhone records.");
    await expect.poll(async () => (await listInbox(context)).length).toBe(1);
    const [entry] = await listInbox(context);
    const audio = await context.request.get(`/api/entries/${entry.id}/audio/0`);
    expect(audio.status()).toBe(200);
    expect(audio.headers()["content-type"]).toContain("audio/mp4");

    await openNotes(page);
    await page.getByTestId("entry-row").tap();
    const player = page.getByTestId("audio-player");
    await player.getByRole("button", { name: "Play recording" }).tap();
    await expect(player.getByRole("button", { name: "Pause recording" })).toBeVisible();
    await expect(player).toContainText(/0:0[1-9] \/ 0:0\d/, { timeout: 15_000 });
  });
});

// ----------------------------------------------------------------- every screen

const LONG_TITLE = "A deliberately long title that has to wrap over several lines on a small phone";
const owner = freshUser("phone");

const SIZES = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 15", width: 393, height: 852 },
  { name: "iPhone Pro Max", width: 430, height: 932 },
  { name: "iPhone 15 on its side", width: 852, height: 393 },
];

async function openFirstNote(page: Page) {
  await page.getByTestId("entry-row").first().tap();
  await expect(page.getByTestId("entry-detail")).toBeVisible();
}

test.describe("every screen on a phone", () => {
  test.describe.configure({ mode: "serial" });

  test("an account with notes, folders, a reminder and a long title", async ({ page, context }) => {
    await signIn(context, owner);
    await page.goto("/");
    await recordWithTaps(page, "What if project Lighthouse had a weekly summary. It is an idea worth testing.");
    await recordWithTaps(page, "In the book Atomic Habits the author says small steps add up.");
    await openNotes(page);
    await expect(page.getByTestId("entry-row")).toHaveCount(2);
    await page.getByTestId("organize-button").tap();
    await expect(page.getByTestId("organize-message")).toContainText("Filed 2 notes");

    await recordWithTaps(
      page,
      "We had a meeting with the supplier and we agreed on a twelve percent discount. Separately, remind me to call Peter tomorrow at 3pm.",
    );
    await openNotes(page);
    await expect(page.getByTestId("inbox-list").getByTestId("entry-row")).toHaveCount(2);
    await page.getByTestId("entry-row").filter({ hasText: "supplier" }).tap();
    const title = page.getByTestId("entry-detail").getByLabel("Title");
    await title.fill(LONG_TITLE);
    await title.blur();
    await page.getByRole("button", { name: "Close note" }).tap();
    await expect(page.getByTestId("entry-row").filter({ hasText: LONG_TITLE })).toBeVisible();
  });

  for (const size of SIZES) {
    test(`${size.name} (${size.width} by ${size.height}): nothing scrolls sideways, is too small to tap, or zooms`, async ({ page, context }) => {
      await page.setViewportSize({ width: size.width, height: size.height });

      await page.goto("/sign-in");
      await expect(page.getByLabel("Test user name")).toBeVisible();
      await expectComfortable(page, "sign-in");

      await signIn(context, owner);
      await page.goto("/");
      const button = page.getByTestId("record-button");
      await expect(button).toBeVisible();
      await expectComfortable(page, "home");
      // The button and the two links under it all fit on the screen at once.
      const stone = (await button.boundingBox())!;
      expect(stone.y).toBeGreaterThanOrEqual(0);
      expect(stone.y + stone.height).toBeLessThanOrEqual(size.height);
      expect(Math.min(stone.width, stone.height)).toBeGreaterThanOrEqual(120);
      for (const link of await page.locator("nav a").all()) {
        const box = (await link.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(stone.y + stone.height - 1);
        expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      }

      await openNotes(page);
      await expect(page.getByTestId("entry-row").filter({ hasText: LONG_TITLE })).toBeVisible();
      await expectComfortable(page, "notes, inbox");

      await page.getByTestId("entry-row").filter({ hasText: LONG_TITLE }).tap();
      const title = page.getByTestId("entry-detail").getByLabel("Title");
      await expect(title).toHaveValue(LONG_TITLE);
      await expectComfortable(page, "a note");
      if (size.width < 500) {
        // The whole title shows, over more than one line.
        const lineHeight = await title.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
        expect((await title.boundingBox())!.height).toBeGreaterThan(lineHeight * 1.8);
      }
      await page.getByTestId("entry-folder").tap();
      await expect(page.getByRole("dialog").getByRole("button", { name: "Books and learning" })).toBeVisible();
      await expectComfortable(page, "a note, choosing a folder");
      await page.getByRole("button", { name: "Close note" }).tap();

      await page.getByPlaceholder("Search your notes").fill("supplier");
      await expect(page.getByTestId("search-results").getByTestId("entry-row")).toHaveCount(1);
      await expectComfortable(page, "search results");
      await page.getByPlaceholder("Search your notes").fill("");

      await page.getByRole("tab", { name: /Reminders/ }).tap();
      await expect(page.getByTestId("reminders-open").getByRole("listitem")).toHaveCount(1);
      await expectComfortable(page, "reminders");

      await page.getByRole("tab", { name: /Folders/ }).tap();
      await expect(page.getByTestId("folder-row").filter({ hasText: "Lighthouse" })).toBeVisible();
      await expectComfortable(page, "folders");
      await page.getByRole("button", { name: "New folder" }).tap();
      await expect(page.getByLabel("New folder name")).toBeVisible();
      await expectComfortable(page, "folders, naming a new one");
      await page.keyboard.press("Escape");
      await page.getByLabel("New folder name").blur();

      await page.getByTestId("folder-row").filter({ hasText: "Books and learning" }).tap();
      await expect(page.getByTestId("folder-title")).toHaveText("Books and learning");
      await expectComfortable(page, "a folder");
      await page.getByRole("button", { name: "Delete", exact: true }).tap();
      await expect(page.getByRole("button", { name: "Keep" })).toBeVisible();
      await expectComfortable(page, "a folder, confirming delete");
      await page.getByRole("button", { name: "Keep" }).tap();
      await page.getByRole("button", { name: "Rename" }).tap();
      await expect(page.getByLabel("Folder name")).toBeVisible();
      await expectComfortable(page, "a folder, renaming");

      await page.goto("/chat");
      await expectComfortable(page, "chat, empty");
      await page.getByLabel("Ask about your notes").fill("What discount did we agree with the supplier?");
      await page.getByRole("button", { name: "Send" }).tap();
      await expect(page.getByTestId("chat-answer").last().getByTestId("chat-sources")).toBeVisible();
      await expectComfortable(page, "chat, with an answer");

      await page.goto("/settings");
      await expect(page.getByTestId("usage")).toBeVisible();
      // An iPhone that has not put the app on its home screen is told how.
      await expect(page.getByTestId("home-screen-hint")).toBeVisible();
      await expectComfortable(page, "account");
      await page.getByRole("button", { name: "Delete my account" }).tap();
      await expect(page.getByRole("button", { name: "Keep my account" })).toBeVisible();
      await expectComfortable(page, "account, confirming delete");
      await page.getByRole("button", { name: "Keep my account" }).tap();

      await page.goto("/privacy");
      await expectComfortable(page, "privacy");
    });
  }
});

// ------------------------------------------------------- keyboard, older iPhones

/** Makes the page believe the on-screen keyboard has covered the bottom of the screen, the way an iPhone does it. */
async function keyboardCovers(page: Page, visibleHeight: number) {
  await page.evaluate((height) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => height });
    viewport.dispatchEvent(new Event("resize"));
  }, visibleHeight);
}

async function onAnOlderIphone(context: BrowserContext) {
  // iPhones before iOS 26 cannot size a text box to its text on their own.
  await context.addInitScript(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = ((property: string, value?: string) =>
      property.includes("field-sizing") ? false : value === undefined ? supports(property) : supports(property, value)) as typeof CSS.supports;
    const style = document.createElement("style");
    style.textContent = "textarea { field-sizing: fixed !important; }";
    document.addEventListener("DOMContentLoaded", () => document.head.append(style));
  });
}

test.describe("typing on a phone", () => {
  test("in chat, the text box stays just above the keyboard and the latest answer stays in view", async ({ page, context }) => {
    await signIn(context, freshUser("keyboard"));
    await page.goto("/");
    await recordWithTaps(page, "At the supplier meeting we agreed on a twelve percent discount.");
    await page.goto("/chat");
    const box = page.getByLabel("Ask about your notes");
    for (const question of ["What discount did we agree with the supplier?", "Who did we meet?", "What was agreed at the meeting?"]) {
      await box.fill(question);
      await page.getByRole("button", { name: "Send" }).tap();
      await expect(page.getByTestId("chat-answer").last().getByTestId("chat-sources")).toBeVisible();
    }

    const full = page.viewportSize()!.height;
    const visible = full - 336; // an iPhone keyboard is about 336 px tall
    await box.tap();
    await keyboardCovers(page, visible);

    const input = (await box.boundingBox())!;
    expect(input.y + input.height).toBeLessThanOrEqual(visible);
    expect(input.y + input.height).toBeGreaterThan(visible - 40);
    const send = (await page.getByRole("button", { name: "Send" }).boundingBox())!;
    expect(send.y + send.height).toBeLessThanOrEqual(visible);
    // The end of the conversation is still on screen, above the box.
    const last = (await page.getByTestId("chat-answer").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(input.y + 1);
    expect(last.y + last.height).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Keyboard away again: back to the full screen.
    await keyboardCovers(page, full);
    const after = (await box.boundingBox())!;
    expect(after.y + after.height).toBeGreaterThan(full - 80);
  });

  test("on an older iPhone, a long title and a long question still show in full", async ({ page, context }) => {
    await onAnOlderIphone(context);
    await page.setViewportSize({ width: 375, height: 667 });
    await signIn(context, freshUser("older"));
    await page.goto("/");
    expect(await page.evaluate(() => CSS.supports("field-sizing", "content"))).toBe(false);
    await recordWithTaps(page, "A short thought.");
    await openNotes(page);
    await openFirstNote(page);
    const title = page.getByTestId("entry-detail").getByLabel("Title");
    const oneLine = (await title.boundingBox())!.height;
    await title.fill(LONG_TITLE);
    await expect.poll(async () => (await title.boundingBox())!.height).toBeGreaterThan(oneLine * 1.8);
    expect(await title.evaluate((element: HTMLTextAreaElement) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(2);
    await title.blur();

    // Reopened, it is still shown in full.
    await page.getByRole("button", { name: "Close note" }).tap();
    await openFirstNote(page);
    await expect(title).toHaveValue(LONG_TITLE);
    expect(await problemsOnScreen(page)).toEqual([]);

    await page.goto("/chat");
    const box = page.getByLabel("Ask about your notes");
    const empty = (await box.boundingBox())!.height;
    await box.fill("A long question that keeps going so that it needs more than one line of the box on a narrow phone screen, and then some more.");
    await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(empty * 1.5);
    expect(await box.evaluate((element: HTMLTextAreaElement) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(2);
    // And it goes back to one line once the question is sent.
    await page.getByRole("button", { name: "Send" }).tap();
    await expect.poll(async () => (await box.boundingBox())!.height).toBeLessThanOrEqual(empty + 1);
  });

  test("the home-screen tip is gone once the app is on the home screen", async ({ page, context }) => {
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "standalone", { configurable: true, get: () => true });
    });
    await signIn(context, freshUser("installed"));
    await page.goto("/settings");
    await expect(page.getByTestId("usage")).toBeVisible();
    await expect(page.getByTestId("home-screen-hint")).toHaveCount(0);
  });
});
