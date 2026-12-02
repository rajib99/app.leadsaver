import { brandVars } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function Home() {
  const { business_name: business, assistant_name: assistant } = await brandVars();
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 px-4 py-12">
      <h1 className="text-3xl font-semibold">{business}</h1>
      <p className="text-lg">Message us on Messenger or WhatsApp. {assistant}, our automated assistant, asks a few quick questions about what you&apos;re looking for and books you a time with one of our agents.</p>
      <p className="text-muted-foreground">Your answers are only used to help with your enquiry. Send STOP at any time to delete your data.</p>
      <p className="flex gap-4 text-sm"><a className="underline" href="/privacy">Privacy policy</a><a className="underline" href="/data-deletion">Delete my data</a></p>
    </main>
  );
}
