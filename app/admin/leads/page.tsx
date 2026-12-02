import { and, desc, eq, ilike, isNotNull, ne, or } from "drizzle-orm";
import Link from "next/link";
import { TierBadge } from "@/components/tier-badge";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { db, schema } from "@/lib/db";
import { timezone } from "@/lib/settings";
import { formatShort } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function LeadsPage({ searchParams }: { searchParams: Promise<{ q?: string; tier?: string; qualified?: string }> }) {
  await requireRole("owner", "agent");
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const tier = ["hot", "warm", "cold"].includes(params.tier ?? "") ? params.tier! : "";
  const qualifiedOnly = params.qualified === "1";
  const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const u = schema.users;
  const [rows, tz] = await Promise.all([
    db().select().from(u).where(and(
      ne(u.status, "deleted"),
      q ? or(ilike(u.phone, like), ilike(u.name, like), ilike(u.contactPhone, like), ilike(u.email, like)) : undefined,
      tier ? eq(u.leadTier, tier) : undefined,
      qualifiedOnly ? isNotNull(u.qualifiedAt) : undefined,
    )).orderBy(desc(u.createdAt)).limit(200),
    timezone(),
  ]);
  return (
    <>
      <PageTitle>Leads</PageTitle>
      <form className="flex flex-wrap gap-2">
        <Input name="q" defaultValue={q} placeholder="Name, phone or email" aria-label="Search" className="max-w-xs" />
        <Select name="tier" defaultValue={tier} aria-label="Tier" className="w-36">
          <option value="">All tiers</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cold">Cold</option>
        </Select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="qualified" value="1" defaultChecked={qualifiedOnly} />Qualified only</label>
        <Button>Filter</Button>
      </form>
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left"><tr><th className="p-2 pl-4">Lead</th><th className="p-2">Contact</th><th className="p-2">Score</th><th className="p-2">Stage</th><th className="p-2 pr-4">Created</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.phone} className="border-t">
                <td className="p-2 pl-4">
                  <Link className="underline" href={`/admin/leads/${encodeURIComponent(r.phone)}`}>{r.name ?? r.phone}</Link>
                  <div className="text-xs text-muted-foreground">{r.status === "active" ? (r.qualifiedAt ? "qualified" : r.profileComplete ? "awaiting phone" : "in progress") : r.status.replace(/_/g, " ")}</div>
                </td>
                <td className="p-2"><div className="break-all">{r.contactPhone ?? "—"}</div>{r.email && <div className="break-all text-xs text-muted-foreground">{r.email}</div>}</td>
                <td className="p-2"><TierBadge tier={r.leadTier} score={r.leadScore} />{r.blocked && <Badge className="ml-1">blocked</Badge>}</td>
                <td className="p-2">{r.stage}</td>
                <td className="p-2 pr-4 whitespace-nowrap">{formatShort(r.createdAt, tz)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="p-4 text-muted-foreground">No leads found.</td></tr>}
          </tbody>
        </table>
      </Card>
    </>
  );
}
