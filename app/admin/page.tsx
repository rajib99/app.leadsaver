import { sql } from "drizzle-orm";
import Link from "next/link";
import { Card, PageTitle, Stat } from "@/components/ui/card";
import { requireRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { timezone } from "@/lib/settings";

export const dynamic = "force-dynamic";

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "—");

export default async function DashboardPage() {
  await requireRole("owner");
  const tz = await timezone();
  const one = async <T,>(q: ReturnType<typeof sql>) => (await db().execute(q)).rows[0] as T;
  const today = sql`(date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})`;
  const leads = await one<{ total: number; consented: number; qualified: number; today: number; hot: number; warm: number; cold: number }>(sql`
    SELECT count(*) FILTER (WHERE status <> 'deleted')::int total,
           count(*) FILTER (WHERE consent_at IS NOT NULL)::int consented,
           count(*) FILTER (WHERE qualified_at IS NOT NULL)::int qualified,
           count(*) FILTER (WHERE created_at >= ${today} AND status <> 'deleted')::int today,
           count(*) FILTER (WHERE lead_tier = 'hot' AND qualified_at IS NOT NULL)::int hot,
           count(*) FILTER (WHERE lead_tier = 'warm' AND qualified_at IS NOT NULL)::int warm,
           count(*) FILTER (WHERE lead_tier = 'cold' AND qualified_at IS NOT NULL)::int cold
    FROM users`);
  const appts = await one<{ upcoming: number; booked_total: number; completed: number; no_show: number }>(sql`
    SELECT count(*) FILTER (WHERE status = 'booked' AND starts_at > now())::int upcoming,
           count(DISTINCT phone)::int booked_total,
           count(*) FILTER (WHERE status = 'completed')::int completed,
           count(*) FILTER (WHERE status = 'no_show')::int no_show
    FROM appointments`);
  const open = await one<{ n: number }>(sql`SELECT count(*)::int n FROM escalations WHERE status = 'open'`);
  const days = (await db().execute(sql`
    WITH d AS (SELECT generate_series(0, 13) AS back),
    day AS (SELECT (date_trunc('day', now() AT TIME ZONE ${tz}) - back * interval '1 day')::date AS day FROM d)
    SELECT day::text,
      (SELECT count(*) FROM users u WHERE (u.created_at AT TIME ZONE ${tz})::date = day AND u.status <> 'deleted')::int AS new_leads,
      (SELECT count(*) FROM users u WHERE (u.qualified_at AT TIME ZONE ${tz})::date = day)::int AS qualified,
      (SELECT count(*) FROM appointments a WHERE (a.created_at AT TIME ZONE ${tz})::date = day)::int AS bookings
    FROM day ORDER BY day DESC`)).rows as { day: string; new_leads: number; qualified: number; bookings: number }[];

  return (
    <>
      <PageTitle>Dashboard</PageTitle>
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="New leads today" value={leads.today} hint={`${leads.total} in total`} />
        <Stat label="Qualified" value={leads.qualified} hint={`${pct(leads.qualified, leads.consented)} of ${leads.consented} who agreed to chat`} />
        <Stat label="Hot / warm / cold" value={`${leads.hot} / ${leads.warm} / ${leads.cold}`} hint="Qualified leads by tier" />
        <Stat label="Upcoming appointments" value={appts.upcoming} hint={`${pct(appts.booked_total, leads.qualified)} of qualified leads booked · ${appts.completed} completed · ${appts.no_show} no-shows`} />
      </section>
      {open.n > 0 && <p><Link className="underline" href="/admin/inbox">{open.n} open item{open.n === 1 ? "" : "s"} in the inbox</Link></p>}
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <caption className="p-4 text-left font-medium">Last 14 days ({tz})</caption>
          <thead className="bg-muted text-left"><tr><th className="p-2 pl-4">Date</th><th className="p-2 text-right">New leads</th><th className="p-2 text-right">Qualified</th><th className="p-2 pr-4 text-right">Bookings made</th></tr></thead>
          <tbody className="tabular-nums">
            {days.map((d) => (
              <tr key={d.day} className="border-t"><td className="p-2 pl-4">{d.day}</td><td className="p-2 text-right">{d.new_leads}</td><td className="p-2 text-right">{d.qualified}</td><td className="p-2 pr-4 text-right">{d.bookings}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
