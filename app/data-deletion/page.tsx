import { brandVars } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Delete your data", description: "How to delete all your data." };

/** Meta's "Data Deletion Instructions URL" for the app. */
export default async function DataDeletionPage() {
  const { business_name: business } = await brandVars();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-10 leading-relaxed">
      <h1 className="text-2xl font-semibold">Delete your data</h1>
      <ol className="list-decimal pl-6">
        <li>Open your conversation with {business} on Messenger or WhatsApp.</li>
        <li>Send <strong>STOP</strong> (or choose &quot;Delete my data&quot; from the Messenger menu).</li>
        <li>Your answers, voice messages and conversation are deleted from our system straight away, any upcoming appointment is cancelled, and you get a confirmation message.</li>
      </ol>
      <p>If you can no longer use the chat, contact {business} directly and we will delete your data within 7 days.</p>
      <p><a className="underline" href="/privacy">Privacy policy</a></p>
    </main>
  );
}
