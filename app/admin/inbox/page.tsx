import { desc, sql } from "drizzle-orm";
import Link from "next/link";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageTitle } from "@/components/ui/card";
import { requireRole } from "@/lib/admin-auth";
import { db, schema } from "@/lib/db";
import { timezone } from "@/lib/settings";
import { formatWhen } from "@/lib/time";
import { resolveEscalationAction } from "../actions";

export const dynamic = "force-dynamic";

const KIND: Record<string, string> = { human: "Wants a person", hot_lead: "Hot lead", booking: "Booking", injection: "Suspicious message" };

export default async function InboxPage() {
  await requireRole("owner", "agent");
  const [rows, tz] = await Promise.all([
    db().select().from(schema.escalations)
      .orderBy(sql`CASE WHEN ${schema.escalations.status} = 'open' THEN 0 ELSE 1 END`, desc(schema.escalations.createdAt)).limit(200),
    timezone(),
  ]);
  return (
    <>
      <PageTitle>Inbox</PageTitle>
      {rows.length === 0 && <p className="text-muted-foreground">Nothing here yet.</p>}
      <div className="flex flex-col gap-3">
        {rows.map((e) => (
          <Card key={e.id} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{KIND[e.kind] ?? e.kind}</Badge><Badge>{e.status}</Badge>
              <Link className="text-sm underline" href={`/admin/leads/${encodeURIComponent(e.phone)}`}>{e.phone}</Link>
              <span className="text-sm text-muted-foreground">{formatWhen(e.createdAt, tz)}</span>
            </div>
            <p className="whitespace-pre-wrap break-words">{e.reason}</p>
            {e.status === "open" && (
              <ActionForm action={resolveEscalationAction}><input type="hidden" name="id" value={e.id} /><Button variant="outline">Mark resolved</Button></ActionForm>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
