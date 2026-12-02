import { and, eq, isNull } from "drizzle-orm";
import { bookingSettings, offerSlots, upcomingAppointment } from "@/lib/booking";
import { getChannel } from "@/lib/channel";
import { db, schema } from "@/lib/db";
import { answersToValues, loadAnswers, loadQuestions } from "@/lib/profile";
import { msg } from "@/lib/settings";

export type ContactStep = "number" | null;

/**
 * After every qualification question: the phone number the team will call, unless the channel already gave us one
 * (WhatsApp, the simulator). Derived from the lead row, so there is no extra state to drift.
 */
export function pendingContactStep(u: { profileComplete: boolean; contactPhone: string | null } | undefined): ContactStep {
  if (!u?.profileComplete) return null;
  return u.contactPhone ? null : "number";
}

export async function contactQuestion() {
  return msg("phone_request");
}

/** One line per answer for the team: "Intent: Buy · Budget: $500k–1M · Timeline: As soon as possible". */
export async function leadSummary(phone: string): Promise<string> {
  const [questions, answers] = await Promise.all([loadQuestions(), loadAnswers(phone)]);
  const values = answersToValues(answers);
  return questions.filter((q) => values[q.key] != null && !["name", "email", "notes"].includes(q.key)).map((q) => {
    const v = values[q.key];
    const label = Array.isArray(q.options) ? (q.options as { value: string; label: string }[]).find((o) => o.value === v)?.label : undefined;
    return `${q.key.replace(/_/g, " ")}: ${label ?? (typeof v === "object" ? JSON.stringify(v) : String(v))}`;
  }).join(" · ");
}

/**
 * The closing step, run once when a lead is fully qualified and reachable: thank them, flag a hot lead for the
 * team, and offer appointment times when booking is on and the score is high enough (else a hand-off message).
 * Idempotent: returns null if it already ran.
 */
export async function closingStep(phone: string): Promise<string | null> {
  const d = db();
  const [user] = await d.update(schema.users).set({ qualifiedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(schema.users.phone, phone), eq(schema.users.profileComplete, true), isNull(schema.users.qualifiedAt))).returning();
  if (!user) return null;
  if (user.leadTier === "hot") {
    await d.insert(schema.escalations).values({
      phone, kind: "hot_lead", reason: `Hot lead (score ${user.leadScore})${user.name ? `: ${user.name}` : ""}. ${await leadSummary(phone)}`,
    });
  }
  const parts = [await msg("qualification_done")];
  const cfg = await bookingSettings();
  if (await upcomingAppointment(phone)) {
    // Booked during the questions already: nothing more to offer.
  } else if (cfg.enabled && user.leadScore >= cfg.min_score_to_offer) {
    parts.push((await offerSlots(phone)).text);
  } else {
    parts.push(await msg("nurture_done"));
  }
  if (getChannel().enforcesServiceWindow) parts.push(await msg("check_in_hint"));
  return parts.join("\n\n");
}

/** True once the closing step has run for this lead. */
export const isQualified = (u: { qualifiedAt: Date | null } | undefined) => !!u?.qualifiedAt;
