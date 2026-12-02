import { and, asc, eq, gt, lt, ne, sql } from "drizzle-orm";
import { inngest } from "@/inngest/client";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { answersToValues, loadAnswers } from "@/lib/profile";
import { getSetting, msg, timezone } from "@/lib/settings";
import { type AppointmentType, type BookingSettings, DEFAULT_BOOKING } from "@/lib/settings-defaults";
import { dateKey, formatWhen, parseHm, zonedParts, zonedToUtc } from "@/lib/time";

const { appointments, users } = schema;

export type Appointment = typeof appointments.$inferSelect;
type Busy = { startsAt: Date; endsAt: Date };
export type PartOfDay = "morning" | "afternoon" | "evening";

export async function bookingSettings(): Promise<BookingSettings> {
  return { ...DEFAULT_BOOKING, ...(await getSetting<Partial<BookingSettings>>("booking")) };
}

export function appointmentType(cfg: BookingSettings, key: string): AppointmentType | undefined {
  return cfg.appointment_types.find((t) => t.key === key);
}

/**
 * Every start time a `minutes`-long appointment could take, in order: inside opening hours, after the minimum
 * notice, within days_ahead, and where fewer than `capacity` booked appointments overlap. Pure, for testing.
 */
export function generateSlots(cfg: BookingSettings, tz: string, now: Date, minutes: number, busy: Busy[]): Date[] {
  const earliest = now.getTime() + cfg.min_notice_hours * 3600_000;
  const today = zonedParts(now, tz);
  const out: Date[] = [];
  for (let i = 0; i <= cfg.days_ahead; i++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const [y, m, d] = [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
    const hours = cfg.hours[(["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const)[day.getUTCDay()]!];
    if (!hours) continue;
    const [oh, om] = parseHm(hours[0]);
    const [ch, cm] = parseHm(hours[1]);
    const close = zonedToUtc(y, m, d, ch, cm, tz).getTime();
    for (let t = zonedToUtc(y, m, d, oh, om, tz).getTime(); t + minutes * 60_000 <= close; t += cfg.slot_step_minutes * 60_000) {
      if (t < earliest) continue;
      const end = t + minutes * 60_000;
      const overlapping = busy.filter((b) => b.startsAt.getTime() < end && b.endsAt.getTime() > t).length;
      if (overlapping < cfg.capacity) out.push(new Date(t));
    }
  }
  return out;
}

/** A few choices on different days, alternating morning and afternoon, so the first offer is not three 9 AMs. */
export function spreadSlots(slots: Date[], count: number, tz: string): Date[] {
  const byDay = new Map<string, Date[]>();
  for (const s of slots) byDay.set(dateKey(s, tz), [...(byDay.get(dateKey(s, tz)) ?? []), s]);
  const picked: Date[] = [];
  let afternoon = false;
  for (const day of byDay.values()) {
    if (picked.length >= count) break;
    const choice = (afternoon && day.find((s) => zonedParts(s, tz).hour >= 13)) || day[0]!;
    picked.push(choice);
    afternoon = !afternoon;
  }
  for (const s of slots) {
    if (picked.length >= count) break;
    if (!picked.some((p) => p.getTime() === s.getTime())) picked.push(s);
  }
  return picked.sort((a, b) => a.getTime() - b.getTime());
}

const inPart = (d: Date, tz: string, part: PartOfDay) => {
  const h = zonedParts(d, tz).hour;
  return part === "morning" ? h < 12 : part === "afternoon" ? h >= 12 && h < 17 : h >= 17;
};

async function busyAppointments(now: Date, horizonDays: number, excludePhone?: string, tx: Pick<ReturnType<typeof db>, "select"> = db()): Promise<Busy[]> {
  return tx.select({ startsAt: appointments.startsAt, endsAt: appointments.endsAt }).from(appointments).where(and(
    eq(appointments.status, "booked"), gt(appointments.endsAt, now), lt(appointments.startsAt, new Date(now.getTime() + (horizonDays + 1) * 86400_000)),
    excludePhone ? ne(appointments.phone, excludePhone) : undefined,
  ));
}

/** Open start times for a type, filtered to a date ("YYYY-MM-DD" in the business timezone) or part of day if asked. */
export async function availableSlots(opts: { type: string; date?: string; partOfDay?: PartOfDay; limit?: number; excludePhone?: string; now?: Date }) {
  const [cfg, tz] = await Promise.all([bookingSettings(), timezone()]);
  const type = appointmentType(cfg, opts.type);
  if (!type) return [];
  const now = opts.now ?? new Date();
  let slots = generateSlots(cfg, tz, now, type.minutes, await busyAppointments(now, cfg.days_ahead, opts.excludePhone));
  if (opts.date) slots = slots.filter((s) => dateKey(s, tz) === opts.date);
  if (opts.partOfDay) slots = slots.filter((s) => inPart(s, tz, opts.partOfDay!));
  const limit = opts.limit ?? cfg.offer_count;
  return opts.date || opts.partOfDay ? slots.slice(0, limit) : spreadSlots(slots, limit, tz);
}

/** The appointment type to offer this lead, from their answers (for example sellers get a valuation visit). */
export async function defaultTypeFor(phone: string, cfg?: BookingSettings): Promise<string> {
  const c = cfg ?? (await bookingSettings());
  const values = answersToValues(await loadAnswers(phone));
  const mapped = c.type_by_answer?.map?.[String(values[c.type_by_answer.key])];
  return mapped && appointmentType(c, mapped) ? mapped : c.default_type;
}

export const formatSlotList = (slots: Date[], tz: string) => slots.map((s, i) => `${i + 1}. ${formatWhen(s, tz)}`).join("\n");

/** Offers the next times and remembers them, so a reply of "2" books the second. Returns the message to send. */
export async function offerSlots(phone: string, opts: { type?: string; key?: "booking_offer" | "booking_slot_taken" } = {}) {
  const [cfg, tz] = await Promise.all([bookingSettings(), timezone()]);
  const type = opts.type ?? (await defaultTypeFor(phone, cfg));
  const slots = await availableSlots({ type, excludePhone: phone });
  if (!slots.length) {
    await db().update(users).set({ offeredSlots: null }).where(eq(users.phone, phone));
    return { text: await msg("booking_no_slots"), slots };
  }
  await db().update(users).set({ offeredSlots: { type, starts: slots.map((s) => s.toISOString()), at: new Date().toISOString() } }).where(eq(users.phone, phone));
  const label = appointmentType(cfg, type)?.label ?? type;
  return { text: await msg(opts.key ?? "booking_offer", { appointment_label: label, slots: formatSlotList(slots, tz) }), slots };
}

const ORDINALS: Record<string, number> = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, fifth: 5, "5th": 5, last: -1 };

/**
 * A short reply that picks one of the offered times by number: "2", "#2", "option 2", "the second one", "2 please".
 * Anything longer or vaguer is left to the agent.
 */
export function pickOffered(text: string, starts: string[]): string | null {
  const t = text.trim().toLowerCase().replace(/[.!)]+$/, "");
  if (t.split(/\s+/).length > 4) return null;
  const m = t.match(/^(?:option|number|no\.?|#|slot|time)?\s*(\d{1,2})(?:\s*(?:please|pls|thanks|works))?$/)
    ?? t.match(/^(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last)(?:\s+(?:one|option|time|slot))?(?:\s*(?:please|pls))?$/);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : ORDINALS[m[1]!]!;
  const i = n === -1 ? starts.length - 1 : n - 1;
  return starts[i] ?? null;
}

export type BookResult =
  | { ok: true; appointment: Appointment; when: string; label: string; note: string }
  | { ok: false; error: string; taken?: boolean; current?: { appointment_id: string; when: string } };

/**
 * Books one slot. Serialized with an advisory lock and re-checked inside it, so two leads can never take the
 * same last place. Rescheduling cancels the lead's existing booking in the same transaction.
 */
export async function bookAppointment(phone: string, typeKey: string, startIso: string, opts: { reschedule?: boolean; actor?: string } = {}): Promise<BookResult> {
  const [cfg, tz] = await Promise.all([bookingSettings(), timezone()]);
  if (!cfg.enabled) return { ok: false, error: "booking is turned off; offer to have an agent call instead" };
  const type = appointmentType(cfg, typeKey);
  if (!type) return { ok: false, error: `unknown appointment type; use one of ${cfg.appointment_types.map((t) => t.key).join(", ")}` };
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return { ok: false, error: "start must be an ISO time from get_available_slots" };
  const now = new Date();

  const result = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('appointments'))`);
    const [current] = await tx.select().from(appointments).where(and(eq(appointments.phone, phone), eq(appointments.status, "booked")));
    if (current && !opts.reschedule) {
      return { ok: false as const, error: "the lead already has an appointment; pass reschedule=true to move it", current: { appointment_id: current.id, when: formatWhen(current.startsAt, tz) } };
    }
    const busy = await busyAppointments(now, cfg.days_ahead, phone, tx);
    const open = generateSlots(cfg, tz, now, type.minutes, busy);
    if (!open.some((s) => s.getTime() === start.getTime())) return { ok: false as const, taken: true, error: "that time is not available; call get_available_slots again" };
    if (current) {
      await tx.update(appointments).set({ status: "cancelled", cancelledBy: "lead", updatedAt: now }).where(eq(appointments.id, current.id));
    }
    const [row] = await tx.insert(appointments).values({ phone, type: type.key, startsAt: start, endsAt: new Date(start.getTime() + type.minutes * 60_000) }).returning();
    await tx.update(users).set({ offeredSlots: null, stage: "appointment", updatedAt: now }).where(eq(users.phone, phone));
    return { ok: true as const, appointment: row!, rescheduled: current?.id };
  });
  if (!result.ok) return result;

  const when = formatWhen(start, tz);
  const [lead] = await db().select({ name: users.name }).from(users).where(eq(users.phone, phone));
  await db().insert(schema.escalations).values({
    phone, kind: "booking", reason: `${result.rescheduled ? "Rescheduled" : "New"} ${type.label}: ${when}${lead?.name ? ` with ${lead.name}` : ""}`,
  });
  await audit(opts.actor ?? "user", result.rescheduled ? "appointment.rescheduled" : "appointment.booked", "appointment", result.appointment.id, { type: type.key });
  await inngest.send({ id: `appt-${result.appointment.id}`, name: "appointment/booked", data: { appointmentId: result.appointment.id } });
  return { ok: true, appointment: result.appointment, when, label: type.label, note: await msg("booking_confirmed", { appointment_label: type.label, when }) };
}

export async function upcomingAppointment(phone: string): Promise<Appointment | undefined> {
  const [row] = await db().select().from(appointments)
    .where(and(eq(appointments.phone, phone), eq(appointments.status, "booked"), gt(appointments.endsAt, new Date())))
    .orderBy(asc(appointments.startsAt)).limit(1);
  return row;
}

/** Cancels a booked appointment. by: lead (from the chat), team (from the admin) or system. */
export async function cancelAppointment(id: string, by: "lead" | "team" | "system", actor: string = by) {
  const [row] = await db().update(appointments).set({ status: "cancelled", cancelledBy: by, updatedAt: new Date() })
    .where(and(eq(appointments.id, id), eq(appointments.status, "booked"))).returning();
  if (!row) return { ok: false as const, error: "no booked appointment with that id" };
  const [cfg, tz] = await Promise.all([bookingSettings(), timezone()]);
  const label = appointmentType(cfg, row.type)?.label ?? row.type;
  const when = formatWhen(row.startsAt, tz);
  await audit(actor, "appointment.cancelled", "appointment", id, { by });
  return { ok: true as const, appointment: row, label, when, note: await msg(by === "team" ? "booking_cancelled_by_team" : "booking_cancelled", { appointment_label: label, when }) };
}

/** The reminder text for an appointment, or null when it was cancelled or moved, or already reminded. */
export async function reminderFor(id: string): Promise<{ phone: string; text: string } | null> {
  const [row] = await db().select().from(appointments).where(eq(appointments.id, id));
  if (!row || row.status !== "booked" || row.reminderSentAt || row.startsAt.getTime() < Date.now()) return null;
  const [cfg, tz] = await Promise.all([bookingSettings(), timezone()]);
  const label = appointmentType(cfg, row.type)?.label ?? row.type;
  return { phone: row.phone, text: await msg("appointment_reminder", { appointment_label: label, when: formatWhen(row.startsAt, tz) }) };
}

export async function markReminded(id: string) {
  await db().update(appointments).set({ reminderSentAt: new Date() }).where(eq(appointments.id, id));
}
