import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  availableSlots, bookAppointment, cancelAppointment, generateSlots, offerSlots, pickOffered, reminderFor, spreadSlots,
} from "@/lib/booking";
import { closingStep } from "@/lib/conversation/contact";
import { preflight } from "@/lib/conversation/pipeline";
import { db, schema } from "@/lib/db";
import { setSetting } from "@/lib/settings";
import { DEFAULT_BOOKING } from "@/lib/settings-defaults";
import { dateKey, formatWhen, zonedParts, zonedToUtc } from "@/lib/time";
import { inbound, makeUser, outbound, sentEvents } from "./helpers";

const TZ = "America/New_York";
// Monday December 7, 2026, 8:00 AM in New York.
const NOW = new Date("2026-12-07T13:00:00Z");
const local = (d: Date) => { const p = zonedParts(d, TZ); return `${p.weekday} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

describe("time", () => {
  it("converts wall-clock time in the business timezone, across daylight saving", () => {
    expect(zonedToUtc(2026, 12, 7, 9, 0, TZ).toISOString()).toBe("2026-12-07T14:00:00.000Z"); // EST
    expect(zonedToUtc(2026, 3, 6, 9, 0, TZ).toISOString()).toBe("2026-03-06T14:00:00.000Z"); // before the change
    expect(zonedToUtc(2026, 3, 9, 9, 0, TZ).toISOString()).toBe("2026-03-09T13:00:00.000Z"); // EDT
    expect(zonedToUtc(2026, 12, 7, 9, 0, "Europe/London").toISOString()).toBe("2026-12-07T09:00:00.000Z");
    expect(formatWhen(new Date("2026-12-08T19:30:00Z"), TZ)).toBe("Tuesday, December 8 at 2:30 PM");
    expect(dateKey(new Date("2026-12-08T03:00:00Z"), TZ)).toBe("2026-12-07");
  });
});

describe("availability", () => {
  it("respects opening hours, minimum notice, appointment length and closed days", () => {
    const slots = generateSlots(DEFAULT_BOOKING, TZ, NOW, 30, []);
    expect(local(slots[0]!)).toBe("mon 11:00"); // 8 AM now + 3 hours' notice
    const monday = slots.filter((s) => dateKey(s, TZ) === "2026-12-07");
    expect(local(monday.at(-1)!)).toBe("mon 17:30");
    expect(local(generateSlots(DEFAULT_BOOKING, TZ, NOW, 60, []).filter((s) => dateKey(s, TZ) === "2026-12-07").at(-1)!)).toBe("mon 17:00");
    expect(slots.some((s) => zonedParts(s, TZ).weekday === "sun")).toBe(false);
    const saturday = slots.filter((s) => zonedParts(s, TZ).weekday === "sat");
    expect(local(saturday[0]!)).toBe("sat 10:00");
    expect(local(saturday.at(-1)!)).toBe("sat 15:30");
    expect(slots.every((s) => s.getTime() <= NOW.getTime() + 15 * 86400_000)).toBe(true);
  });
  it("overlapping bookings fill a slot up to the capacity", () => {
    const at = new Date("2026-12-07T16:00:00Z"); // 11:00
    const busy = [{ startsAt: at, endsAt: new Date(at.getTime() + 3600_000) }];
    const one = generateSlots(DEFAULT_BOOKING, TZ, NOW, 30, busy);
    expect(one.map(local).slice(0, 2)).toEqual(["mon 12:00", "mon 12:30"]);
    expect(generateSlots(DEFAULT_BOOKING, TZ, NOW, 60, busy).map(local)[0]).toBe("mon 12:00");
    expect(generateSlots({ ...DEFAULT_BOOKING, capacity: 2 }, TZ, NOW, 30, busy).map(local)[0]).toBe("mon 11:00");
  });
  it("the first offer spreads over different days and alternates morning and afternoon", () => {
    const picked = spreadSlots(generateSlots(DEFAULT_BOOKING, TZ, NOW, 30, []), 3, TZ);
    expect(picked.map(local)).toEqual(["mon 11:00", "tue 13:00", "wed 09:00"]);
  });
  it("filters by date and part of day", async () => {
    const tue = await availableSlots({ type: "consultation", date: "2026-12-08", partOfDay: "afternoon", limit: 2 });
    expect(tue.map(local)).toEqual(["tue 12:00", "tue 12:30"]);
    expect(await availableSlots({ type: "nonsense" })).toEqual([]);
  });
});

describe("picking an offered time", () => {
  const starts = ["a", "b", "c"];
  it("reads short replies only", () => {
    expect(pickOffered("2", starts)).toBe("b");
    expect(pickOffered("#3", starts)).toBe("c");
    expect(pickOffered("Option 1.", starts)).toBe("a");
    expect(pickOffered("the second one", starts)).toBe("b");
    expect(pickOffered("last", starts)).toBe("c");
    expect(pickOffered("2 please", starts)).toBe("b");
    expect(pickOffered("4", starts)).toBeNull();
    expect(pickOffered("3 bedrooms", starts)).toBeNull();
    expect(pickOffered("can we do 2 on friday instead", starts)).toBeNull();
  });
});

describe("booking", () => {
  const A = "+15550100701";
  const B = "+15550100702";
  const slot = "2026-12-07T16:00:00.000Z"; // Monday 11:00
  const appts = () => db().select().from(schema.appointments);

  it("books an open slot, tells the team and schedules the reminder", async () => {
    await makeUser(A);
    const res = await bookAppointment(A, "consultation", slot);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.when).toBe("Monday, December 7 at 11:00 AM");
    expect(res.note).toContain("You're booked");
    expect(res.appointment.endsAt.toISOString()).toBe("2026-12-07T16:30:00.000Z");
    const [u] = await db().select().from(schema.users).where(eq(schema.users.phone, A));
    expect(u!.stage).toBe("appointment");
    expect((await db().select().from(schema.escalations))[0]).toMatchObject({ kind: "booking", phone: A });
    expect(sentEvents().find((e) => e.name === "appointment/booked")?.data).toEqual({ appointmentId: res.appointment.id });
  });
  it("never double-books: a taken slot, a time that was never offered, or a second booking are refused", async () => {
    await makeUser(A); await makeUser(B);
    expect((await bookAppointment(A, "consultation", slot)).ok).toBe(true);
    expect(await bookAppointment(B, "consultation", slot)).toMatchObject({ ok: false, taken: true });
    expect(await bookAppointment(B, "consultation", "2026-12-07T16:10:00.000Z")).toMatchObject({ ok: false, taken: true });
    expect(await bookAppointment(B, "consultation", "2026-12-13T15:00:00.000Z")).toMatchObject({ ok: false }); // Sunday
    expect(await bookAppointment(A, "consultation", "2026-12-08T15:00:00.000Z")).toMatchObject({ ok: false, current: { when: "Monday, December 7 at 11:00 AM" } });
    expect(await appts()).toHaveLength(1);
  });
  it("concurrent requests for the last place: exactly one wins", async () => {
    await makeUser(A); await makeUser(B);
    const results = await Promise.all([bookAppointment(A, "consultation", slot), bookAppointment(B, "consultation", slot)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await appts()).toHaveLength(1);
  });
  it("rescheduling cancels the old booking and frees its slot", async () => {
    await makeUser(A); await makeUser(B);
    await bookAppointment(A, "consultation", slot);
    const moved = await bookAppointment(A, "consultation", "2026-12-08T15:00:00.000Z", { reschedule: true });
    expect(moved.ok).toBe(true);
    const rows = await appts();
    expect(rows.map((r) => [r.status, r.startsAt.toISOString()]).sort()).toEqual([["booked", "2026-12-08T15:00:00.000Z"], ["cancelled", slot]].sort());
    expect((await bookAppointment(B, "consultation", slot)).ok).toBe(true);
  });
  it("cancelling stops the reminder", async () => {
    await makeUser(A);
    const res = await bookAppointment(A, "valuation", slot);
    if (!res.ok) throw new Error(res.error);
    expect((await reminderFor(res.appointment.id))!.text).toBe("Reminder: your home valuation visit with Acme Realty is on Monday, December 7 at 11:00 AM. Reply here if you need to reschedule.");
    const c = await cancelAppointment(res.appointment.id, "team", "admin@x");
    expect(c).toMatchObject({ ok: true });
    if (c.ok) expect(c.note).toContain("we need to cancel");
    expect(await reminderFor(res.appointment.id)).toBeNull();
    expect((await cancelAppointment(res.appointment.id, "lead")).ok).toBe(false);
  });
  it("refuses when booking is turned off", async () => {
    await makeUser(A);
    await setSetting("booking", { ...DEFAULT_BOOKING, enabled: false });
    expect((await bookAppointment(A, "consultation", slot)).ok).toBe(false);
  });
});

describe("closing step and the numbered reply", () => {
  const P = "+15550100801";
  it("a hot lead is flagged to the team and offered times; replying with a number books it without the LLM", async () => {
    await makeUser(P);
    const text = await closingStep(P);
    expect(text).toContain("Would you like to book a consultation call");
    expect(text).toContain("1. Monday, December 7 at 11:00 AM\n2. Tuesday, December 8 at 1:00 PM\n3. Wednesday, December 9 at 9:00 AM");
    expect((await db().select().from(schema.escalations))[0]).toMatchObject({ kind: "hot_lead" });
    expect((await db().select().from(schema.escalations))[0]!.reason).toContain("timeline: As soon as possible");
    expect(await closingStep(P)).toBeNull(); // only once
    await db().insert(schema.messages).values({ phone: P, direction: "outbound", type: "text", rawText: text!, status: "sent" });

    const m = await inbound(P, "2");
    expect(await preflight(m.id)).toBe("done");
    const [appt] = await db().select().from(schema.appointments);
    expect(appt!.startsAt.toISOString()).toBe("2026-12-08T18:00:00.000Z");
    expect((await outbound(P)).some((t) => t.includes("You're booked") && t.includes("Tuesday, December 8 at 1:00 PM"))).toBe(true);
    // Booked: the natural moment to ask for an appointment reminder alert.
    expect((await outbound(P)).at(-1)).toBe("Remind me before my appointment");
  });
  it("sellers are offered a valuation visit", async () => {
    await makeUser(P, { intent: "sell", property_address: "12 Elm St", location: undefined, budget: undefined, financing: undefined, sell_first: undefined, bedrooms: undefined });
    expect((await offerSlots(P)).text).toContain("home valuation visit");
  });
  it("a lead under the minimum score gets a hand-off message instead of times", async () => {
    await makeUser(P, { timeline: "just_browsing", financing: "not_sure", budget: "under_250k", other_agent: "yes", email: "declined" });
    const text = await closingStep(P);
    expect(text).not.toContain("1. ");
    expect(text).toContain("One of our agents will review your details");
    expect(await db().select().from(schema.escalations)).toHaveLength(0);
  });
  it("a number reply while a question is pending is an answer, not a booking", async () => {
    await makeUser(P);
    await offerSlots(P);
    await db().insert(schema.messages).values({ phone: P, direction: "outbound", type: "text", rawText: "How many bedrooms do you need?", status: "sent" });
    const m = await inbound(P, "2");
    expect(await preflight(m.id)).toBe("agent");
    expect(await db().select().from(schema.appointments)).toHaveLength(0);
  });
});

describe("reminder timing", () => {
  it("reminds the configured hours before, or 2 hours before when booked inside that window, or not at all when too close", async () => {
    const { reminderTime } = await import("@/inngest/functions");
    const start = new Date("2026-12-10T15:00:00Z");
    expect(reminderTime(start, new Date("2026-12-07T15:00:00Z"), 24)!.toISOString()).toBe("2026-12-09T15:00:00.000Z");
    expect(reminderTime(start, new Date("2026-12-10T08:00:00Z"), 24)!.toISOString()).toBe("2026-12-10T13:00:00.000Z");
    expect(reminderTime(start, new Date("2026-12-10T12:30:00Z"), 24)).toBeNull();
  });
});

describe("the opt-in card after an offer", () => {
  it("does not stop a bare number from picking a time", async () => {
    const P = "+15550100901";
    await makeUser(P);
    const text = await closingStep(P);
    await db().insert(schema.messages).values([
      { phone: P, direction: "outbound", type: "text", rawText: text!, status: "sent", createdAt: new Date(Date.now() - 2000) },
      { phone: P, direction: "outbound", type: "optin_request", rawText: "Let me know when an agent has an update", status: "sent", createdAt: new Date(Date.now() - 1000) },
    ]);
    const m = await inbound(P, "1");
    expect(await preflight(m.id)).toBe("done");
    expect(await db().select().from(schema.appointments)).toHaveLength(1);
  });
});
