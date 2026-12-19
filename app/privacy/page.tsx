import Link from "next/link";

export const metadata = { title: "Privacy · Ideaguru" };

const sections: { title: string; body: string[] }[] = [
  {
    title: "What Ideaguru stores",
    body: [
      "Your audio recordings, the text made from them, the notes, reminders and folders built from that text, and the email address or sign-in you use.",
      "Recordings are saved on your device first and sent to our servers when you are online. They are removed from your device once the server has confirmed it has them.",
    ],
  },
  {
    title: "Who can see it",
    body: [
      "Only you. Every note, reminder, folder and audio file is tied to your account, and the server refuses any request for it that does not come from you.",
      "Audio is kept in private storage. It has no public link and can only be played back through your signed-in session.",
    ],
  },
  {
    title: "Other companies involved",
    body: [
      "OpenAI turns your audio into text, structures your notes and answers your questions. Your audio and text are sent to OpenAI for that purpose. OpenAI states that it does not use data sent through its API to train its models, and that it may keep it for a limited time to monitor for abuse.",
      "Vercel hosts the app and stores the audio files. Neon stores the database. Clerk handles sign-in.",
    ],
  },
  {
    title: "Recording other people",
    body: [
      "If you record a meeting or a conversation, you are responsible for telling the people in it and getting the consent the law where you are requires. In many places everyone being recorded must agree first.",
    ],
  },
  {
    title: "Your choices",
    body: [
      "You can download everything you have stored, at any time, from Account.",
      "You can delete a single note, or delete your account. Deleting your account permanently removes your notes, reminders, folders, audio and sign-in from our systems.",
    ],
  },
];

export default function PrivacyPage() {
  return (
    <main className="screen mx-auto max-w-xl">
      <div className="flex flex-col px-6 pb-16">
        <header className="flex h-14 items-center">
          <Link href="/" className="inline-flex min-h-11 min-w-11 items-center text-[14px] text-ink-soft hover:text-ink">
            Back
          </Link>
        </header>
        <h1 className="pb-2 pt-4 text-[30px] font-light tracking-tight text-ink">Privacy</h1>
        <p className="pb-8 text-[16px] leading-relaxed text-ink-soft">
          Ideaguru holds some of your most private material: your own voice and thoughts. This page says plainly what happens to it.
        </p>
        <div className="flex flex-col gap-9">
          {sections.map((section) => (
            <section key={section.title}>
              <h2 className="pb-2 text-[12.5px] font-medium uppercase tracking-[0.14em] text-ink-soft">{section.title}</h2>
              <div className="flex flex-col gap-3 text-[16px] leading-relaxed text-ink">
                {section.body.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
            </section>
          ))}
        </div>
        <p className="pt-10 text-[13px] leading-relaxed text-ink-faint">
          This is a plain-language summary for the beta. It will be replaced by a full privacy policy before Ideaguru opens to the public.
        </p>
      </div>
    </main>
  );
}
