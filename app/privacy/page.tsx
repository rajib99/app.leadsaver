import { brandVars } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy policy", description: "What we keep, why, and how to delete it." };

// Published as the app's Privacy Policy URL for Meta. Keep it true to what the code does, and have it reviewed by a lawyer.
const UPDATED = "December 1, 2026";

export default async function PrivacyPage() {
  const { business_name: business, assistant_name: assistant } = await brandVars();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-10 leading-relaxed">
      <h1 className="text-2xl font-semibold">Privacy policy</h1>
      <p className="text-sm text-muted-foreground">Last updated: {UPDATED}</p>
      <p>{business} uses an automated (AI) assistant, {assistant}, to answer enquiries on Facebook Messenger and WhatsApp, ask a few questions about what you are looking for, and book appointments with our team.</p>

      <h2 className="text-xl font-medium">What we keep</h2>
      <ul className="list-disc pl-6">
        <li>Your Messenger ID (specific to our Page) or WhatsApp number, and our conversation with you, including voice messages and their transcripts.</li>
        <li>Your answers to our questions, such as your name, what you want to buy, rent or sell, the area, your budget, timeline and financing.</li>
        <li>The phone number and email address you give us, and any appointments you book.</li>
        <li>We do not download photos or files you send.</li>
      </ul>

      <h2 className="text-xl font-medium">How we use it</h2>
      <ul className="list-disc pl-6">
        <li>To understand your needs and pass your enquiry to the right member of our team, who may call or email you about it.</li>
        <li>To prioritise enquiries. Each enquiry gets a score from fixed rules based on your answers (for example, your timeline); the AI does not decide it.</li>
        <li>To book, remind you about, and manage your appointments.</li>
        <li>We do not sell your information or use it for advertising.</li>
      </ul>

      <h2 className="text-xl font-medium">Who processes it for us</h2>
      <ul className="list-disc pl-6">
        <li>Meta (Facebook Messenger, WhatsApp): delivering messages.</li>
        <li>Our AI provider: writing the assistant&apos;s replies. Your messages and answers may be processed outside your country.</li>
        <li>Groq: turning voice messages into text.</li>
        <li>Cloudflare: private storage of voice messages. Everything else is kept on our own server.</li>
      </ul>

      <h2 className="text-xl font-medium">How long we keep it, and how to delete it</h2>
      <p>We keep your information until you ask us to delete it. To delete it, send <strong>STOP</strong> in the chat, or choose &quot;Delete my data&quot; from the Messenger menu. Your answers, voice messages and conversation are deleted immediately and upcoming appointments are cancelled. Backups are cleared within 14 days. Meta keeps its own copy of the Messenger or WhatsApp chat, which you can delete in the app.</p>

      <h2 className="text-xl font-medium">Contact</h2>
      <p>For questions or complaints, type &quot;talk to a person&quot; in the chat and a member of our team will reply.</p>
      <p><a className="underline" href="/data-deletion">How to delete your data</a></p>
    </main>
  );
}
