"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EntrySheet } from "@/components/entry-sheet";
import { SendIcon } from "@/components/icons";
import { ScreenHeader } from "@/components/screen-header";
import { leaveTo } from "@/lib/client/api";
import { knownSources, numberCitations, type ShownSource, type Source } from "@/lib/client/citations";
import { useAutoGrow } from "@/lib/client/use-auto-grow";
import { useVisibleHeight } from "@/lib/client/use-visible-height";

type Message = { role: "user" | "assistant"; content: string; sources?: Source[]; failed?: boolean };

type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "sources"; sources: Source[] }
  | { type: "error"; message: string }
  | { type: "done" };

const SUGGESTIONS = ["What did I say I need to do this week?", "Summarise my latest ideas", "What have I learned from books lately?"];

/** Turns "[1]" in an answer into a small button that opens that note. */
function Answer({
  message: raw,
  sources,
  onOpen,
}: {
  message: Message;
  /** Every note found so far in this conversation, by its number, with the number shown on screen. */
  sources: Map<number, ShownSource>;
  onOpen: (entryId: string) => void;
}) {
  // The answer is shown as plain text, so emphasis marks would appear literally.
  const message = { ...raw, content: raw.content.replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=[\s).,;:!?]|$)/g, "$1$2") };
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of message.content.matchAll(/\[(\d+)\]/g)) {
    const source = sources.get(Number(match[1]));
    if (!source) continue;
    const chip = (
      <button
        key={`${match.index}-${source.entryId}`}
        type="button"
        onClick={() => onOpen(source.entryId)}
        aria-label={`Open note: ${source.title}`}
        title={source.title}
        data-inline-chip
        className="mx-0.5 inline-grid h-[1.35em] min-w-[1.35em] translate-y-[-0.1em] place-items-center rounded-full bg-surface px-1 text-[0.72em] text-ink-soft hover:text-ink"
      >
        {source.shown}
      </button>
    );
    // Keep the number on the same line as the word before it, so it never sits alone on a new line.
    const before = message.content.slice(last, match.index);
    const word = /(?:^|\s)(\S{1,24})\s*$/.exec(before)?.[1];
    if (word) {
      parts.push(before.slice(0, before.trimEnd().length - word.length));
      parts.push(
        <span key={`w-${match.index}`} className="whitespace-nowrap">
          {word}
          {chip}
        </span>,
      );
    } else {
      parts.push(before, chip);
    }
    last = match.index + match[0].length;
  }
  parts.push(message.content.slice(last));
  const cited = [...sources.values()]
    .filter((source) => message.content.includes(`[${source.n}]`))
    .sort((a, b) => a.shown - b.shown);
  return (
    <div className="flex flex-col gap-3">
      <p className="whitespace-pre-wrap text-[16px] leading-relaxed text-ink">
        {parts.map((part, index) => (
          <Fragment key={index}>{part}</Fragment>
        ))}
      </p>
      {cited.length > 0 ? (
        <ul className="flex flex-col gap-1" data-testid="chat-sources">
          {cited.map((source) => (
            <li key={source.entryId}>
              <button
                type="button"
                onClick={() => onOpen(source.entryId)}
                className="flex min-h-11 items-center gap-2 text-left text-[13.5px] text-ink-soft hover:text-ink"
              >
                <span className="grid h-5 min-w-5 place-items-center rounded-full bg-surface text-[11px]">{source.shown}</span>
                {source.title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default function ChatPage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [openEntryId, setOpenEntryId] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const showLatest = useCallback(() => {
    // Braces on purpose: newer browsers return a promise from scrolling, and an effect must return nothing.
    bottom.current?.scrollIntoView({ block: "end" });
  }, []);
  useEffect(showLatest, [messages, showLatest]);
  // The text box stays just above the on-screen keyboard, with the latest answer in view.
  useVisibleHeight(screen, showLatest);
  useAutoGrow(box, input);

  const sources = useMemo(() => numberCitations(messages), [messages]);
  const known = useMemo(() => knownSources(messages), [messages]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    const history: Message[] = [...messages, { role: "user", content: text }];
    setMessages([...history, { role: "assistant", content: "" }]);

    const patchAnswer = (change: (answer: Message) => Message) =>
      setMessages((current) => current.map((message, index) => (index === current.length - 1 ? change(message) : message)));

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: history.map(({ role, content }) => ({ role, content })),
          known,
        }),
      });
      if (response.status === 401) return leaveTo("/sign-in");
      if (!response.ok || !response.body) throw new Error("Request failed");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as StreamEvent;
          if (event.type === "text") patchAnswer((answer) => ({ ...answer, content: answer.content + event.delta }));
          else if (event.type === "sources") patchAnswer((answer) => ({ ...answer, sources: event.sources }));
          else if (event.type === "error") {
            patchAnswer((answer) => ({ ...answer, content: answer.content || event.message, failed: true }));
          }
        }
      }
    } catch {
      patchAnswer((answer) => ({
        ...answer,
        content: answer.content || "The answer could not be completed. Please try again.",
        failed: true,
      }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main ref={screen} className="screen visible-height mx-auto flex max-w-2xl flex-col">
      <ScreenHeader title="Ask" />

      <div className="flex-1 overflow-y-auto px-6" aria-live="polite">
        {messages.length === 0 ? (
          <div className="fade flex h-full flex-col items-center justify-center gap-6 pb-10 text-center">
            <p className="max-w-[17rem] text-[20px] font-light leading-snug text-ink">Ask anything about what you have recorded.</p>
            <ul className="flex flex-col gap-1">
              {SUGGESTIONS.map((suggestion) => (
                <li key={suggestion}>
                  <button type="button" onClick={() => void ask(suggestion)} className="min-h-11 text-[14.5px] text-ink-soft hover:text-ink">
                    {suggestion}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex flex-col gap-7 pb-6 pt-2">
            {messages.map((message, index) =>
              message.role === "user" ? (
                <p key={index} className="rise self-end rounded-3xl rounded-br-lg bg-surface px-4 py-2.5 text-[16px] leading-relaxed text-ink">
                  {message.content}
                </p>
              ) : (
                <div key={index} className="rise" data-testid="chat-answer">
                  {message.content ? (
                    <Answer message={message} sources={sources} onOpen={setOpenEntryId} />
                  ) : (
                    <p className="shimmer text-[15px] text-ink-faint">Looking through your notes</p>
                  )}
                </div>
              ),
            )}
            <div ref={bottom} />
          </div>
        )}
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void ask(input);
        }}
        className="px-4 pb-4 pt-2"
      >
        <div className="flex items-end gap-2 rounded-[26px] bg-surface py-1.5 pl-5 pr-1.5">
          <textarea
            ref={box}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void ask(input);
              }
            }}
            rows={1}
            placeholder="Ask about your notes"
            aria-label="Ask about your notes"
            className="field-sizing-content max-h-36 min-h-11 w-full resize-none bg-transparent py-2.5 text-[16px] text-ink outline-none placeholder:text-ink-faint"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            aria-label="Send"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-ink text-sand transition-opacity disabled:opacity-25"
          >
            <SendIcon width={20} height={20} />
          </button>
        </div>
      </form>

      {openEntryId ? <EntrySheet entryId={openEntryId} onClose={() => setOpenEntryId(null)} /> : null}
    </main>
  );
}
