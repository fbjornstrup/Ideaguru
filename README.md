# Ideaguru

One button. Speak, and your thoughts sort themselves.

- **Hold** the button to record while you hold it. **Tap** to start, tap again to stop.
- Every recording is turned into text by AI and understood: what kind of note it is, a title, a summary, the key points, and any reminders with their dates. One recording about several things becomes several notes.
- **Organize** files everything in the inbox into folders (and creates project folders when needed). One tap undoes a run.
- **Ask** answers questions from your notes and links to the notes it used.
- Built for many users: every note, reminder, folder and audio file belongs to one account and is never visible to another.

## How it is put together

| Job | Service |
|---|---|
| Hosting and server code | Vercel (Next.js) |
| Database | Neon Postgres with pgvector, added through Vercel |
| Audio files | Vercel Blob, private |
| Sign-in | Clerk, added through Vercel |
| Transcription, structuring, chat | OpenAI |

The browser never talks to the database or to OpenAI. It calls the app's own JSON routes under `app/api/`, which a native app can reuse later.

```
app/            screens and API routes
components/     the button, the note view, shared pieces
lib/recorder/   button logic, microphone, on-device safekeeping, background upload
lib/server/     the pipeline: upload → transcribe → understand → file; organize; chat
lib/ai/         OpenAI calls, prompts, model names (models.ts), offline stand-in for tests
db/             schema, migrations, and every query (each one requires a user id)
tests/          unit tests (Vitest)
e2e/            browser tests with a pretend microphone (Playwright)
```

## Running it locally

```bash
pnpm install
```

```bash
NEXT_PUBLIC_AUTH_MODE=dev pnpm dev
```

With no settings at all, the app runs fully offline: an embedded database in `.data/`, audio on local disk, a test sign-in, and a simple stand-in for the AI. Set `OPENAI_API_KEY` in `.env.local` to use the real AI locally. Never commit that file.

## Checks

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm test:e2e
```

The browser tests come in two runs. `app` clicks through the whole app with a mouse. `phone` (`e2e/phone.spec.ts`) uses a touch screen, an iPhone-sized display and an iPhone's browser name: the button is pressed with a simulated finger, and every screen is measured at four sizes (three iPhones upright, one on its side) for sideways scrolling, tap targets under 44 px and text fields under 16 px. To run one of them:

```bash
pnpm exec playwright test --project=phone
```

A simulated phone is not an iPhone. The microphone, Safari's own audio format and the lock screen are only proven on a real device.

One more check talks to the real OpenAI service: it generates spoken audio, then runs it through transcription, structuring, filing and chat. It costs a few cents per run and is skipped unless you ask for it. The key is read from the environment and never written to a file.

```bash
IDEAGURU_REAL_AI=1 OPENAI_API_KEY=... pnpm exec vitest run tests/real
```

## Settings on Vercel

| Name | What it is |
|---|---|
| `OPENAI_API_KEY` | OpenAI key. Mark as sensitive. Server only. |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | Set automatically by the Neon integration. |
| `BLOB_READ_WRITE_TOKEN` | Set automatically when the Blob store is connected. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Set automatically by the Clerk integration. |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | `/sign-in` and `/sign-up`. |
| `CRON_SECRET` | Random string; protects the daily clean-up job. |
| `IDEAGURU_MONTHLY_MINUTES_PER_USER` | Recording minutes each person gets per month. Default 300. |
| `IDEAGURU_GLOBAL_MONTHLY_MINUTES` | Ceiling for everyone together per month. Default 20000. |
| `OPENAI_TRANSCRIBE_MODEL`, `OPENAI_UNDERSTAND_MODEL`, `OPENAI_ORGANIZE_MODEL`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBED_MODEL` | Optional. Override the model names in `lib/ai/models.ts`. |

The build command on Vercel is `pnpm vercel-build`, which applies database migrations before building.

## Known limits

- On iPhone, a home-screen web app loses the microphone when the screen locks or another app is opened. The app keeps the screen awake while recording and saves audio every few seconds, so an interruption loses at most the last moments. A native app removes this limit.
- Reminders are a list inside the app. They do not send notifications yet.
