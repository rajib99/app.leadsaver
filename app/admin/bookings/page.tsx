import { and, asc, desc, eq, gte, lt, or } from "drizzle-orm";
import Link from "next/link";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { appointmentType, bookingSettings } from "@/lib/booking";
import { db, schema } from "@/lib/db";
import { timezone } from "@/lib/settings";
import { dateKey, formatWhen } from "@/lib/time";
import { saveAppointmentNotesAction, setAppointmentStatusAction } from "../actions";

export const dynamic = "force-dynamic";

export default async function BookingsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  await requireRole("owner", "agent");
  const past = (await searchParams).view === "past";
  const a = schema.appointments;
  const now = new Date();
  const [tz, cfg] = await Promise.all([timezone(), bookingSettings()]);
  const rows = await db().select({ appt: a, name: schema.users.name, contactPhone: schema.users.contactPhone, tier: schema.users.leadTier, score: schema.users.leadScore })
    .from(a).innerJoin(schema.users, eq(schema.users.phone, a.phone))
    .where(past ? or(lt(a.endsAt, now), and(gte(a.endsAt, now), eq(a.status, "cancelled"))) : and(gte(a.endsAt, now), eq(a.status, "booked")))
    .orderBy(past ? desc(a.startsAt) : asc(a.startsAt)).limit(200);

  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(dateKey(r.appt.startsAt, tz), [...(groups.get(dateKey(r.appt.startsAt, tz)) ?? []), r]);

  return (
    <>
      <PageTitle>Bookings</PageTitle>
      <nav className="flex gap-3 text-sm" aria-label="Bookings view">
        <Link className={past ? "underline" : "font-semibold"} href="/admin/bookings">Upcoming</Link>
        <Link className={past ? "font-semibold" : "underline"} href="/admin/bookings?view=past">Past &amp; cancelled</Link>
        <span className="ml-auto text-muted-foreground">Times in {tz}{cfg.enabled ? "" : " · booking is turned off"}</span>
      </nav>
      {rows.length === 0 && <p className="text-muted-foreground">{past ? "No past appointments." : "No upcoming appointments."}</p>}
      {[...groups.entries()].map(([day, items]) => (
        <section key={day} className="flex flex-col gap-2">
          <h2 className="font-medium">{formatWhen(items[0]!.appt.startsAt, tz).split(" at ")[0]}</h2>
          {items.map(({ appt, name, contactPhone, tier, score }) => (
            <Card key={appt.id} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="tabular-nums">{formatWhen(appt.startsAt, tz).split(" at ")[1]}</strong>
                <span>{appointmentType(cfg, appt.type)?.label ?? appt.type}</span>
                <Link className="underline" href={`/admin/leads/${encodeURIComponent(appt.phone)}`}>{name ?? appt.phone}</Link>
                {contactPhone && <a className="text-sm underline" href={`tel:${contactPhone}`}>{contactPhone}</a>}
                <Badge>{tier} · {score}</Badge>
                {appt.status !== "booked" && <Badge>{appt.status.replace(/_/g, " ")}{appt.cancelledBy ? ` by ${appt.cancelledBy}` : ""}</Badge>}
              </div>
              <ActionForm action={saveAppointmentNotesAction} className="flex gap-2">
                <input type="hidden" name="id" value={appt.id} />
                <Input name="notes" defaultValue={appt.notes ?? ""} placeholder="Notes for the team (property address, who is attending...)" aria-label="Notes" />
                <Button variant="outline">Save</Button>
              </ActionForm>
              {appt.status === "booked" && (
                <div className="flex flex-wrap gap-2">
                  {appt.startsAt < now && (
                    <>
                      <ActionForm action={setAppointmentStatusAction}><input type="hidden" name="id" value={appt.id} /><input type="hidden" name="status" value="completed" /><Button variant="outline">Completed</Button></ActionForm>
                      <ActionForm action={setAppointmentStatusAction}><input type="hidden" name="id" value={appt.id} /><input type="hidden" name="status" value="no_show" /><Button variant="outline">No-show</Button></ActionForm>
                    </>
                  )}
                  <ActionForm action={setAppointmentStatusAction}><input type="hidden" name="id" value={appt.id} /><input type="hidden" name="status" value="cancelled" /><Button variant="destructive">Cancel and notify lead</Button></ActionForm>
                </div>
              )}
            </Card>
          ))}
        </section>
      ))}
    </>
  );
}
