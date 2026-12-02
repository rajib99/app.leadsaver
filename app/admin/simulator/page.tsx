import { PageTitle } from "@/components/ui/card";
import { requireRole } from "@/lib/admin-auth";
import { env } from "@/lib/env";
import { SimulatorChat } from "./chat";

export const dynamic = "force-dynamic";

export default async function SimulatorPage() {
  await requireRole("owner");
  return (
    <>
      <PageTitle>Simulator</PageTitle>
      <p className="text-sm text-muted-foreground">Chat as a lead to try the whole flow: consent, qualification, scoring and booking. Use a new phone number to start over.</p>
      {env.channel() === "mock"
        ? <SimulatorChat />
        : <p className="text-muted-foreground">The simulator only runs with CHANNEL=mock. A live channel is active now.</p>}
    </>
  );
}
