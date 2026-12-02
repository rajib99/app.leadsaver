import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { QUESTION_SEED } from "@/lib/questions-seed";
import { rescoreLead } from "@/lib/scoring";
import { DEFAULT_SETTINGS } from "@/lib/settings-defaults";

export const sentEvents = () => (globalThis as unknown as { __sentEvents: { name: string; id?: string; data: Record<string, unknown> }[] }).__sentEvents;

export async function resetDb() {
  await db().execute(sql`TRUNCATE users, messages, message_embeddings, questions, profile_answers, appointments, settings, admin_users, audit_log, escalations, notification_tokens CASCADE`);
  await db().insert(schema.questions).values(QUESTION_SEED);
  await db().insert(schema.settings).values(Object.entries(DEFAULT_SETTINGS).map(([key, value]) => ({ key, value })));
}

/** A strong buyer: pre-approved, wants to move as soon as possible, no other agent. */
export const BUYER: Record<string, unknown> = {
  name: "Jamie", intent: "buy", property_type: "house", location: "Riverside", budget: "500k_1m", bedrooms: 3, timeline: "asap",
  financing: "pre_approved", sell_first: "no", other_agent: "no", email: "jamie@example.com", notes: "Needs a garden",
};

/** Creates an active lead with every question answered, scored from those answers. */
export async function makeUser(phone: string, overrides: Record<string, unknown> = {}, userFields: Partial<typeof schema.users.$inferInsert> = {}) {
  const answers: Record<string, unknown> = { ...BUYER, ...overrides };
  for (const k of Object.keys(answers)) if (answers[k] === undefined) delete answers[k];
  await db().insert(schema.users).values({
    phone, name: String(answers.name ?? ""), status: "active", profileComplete: true, consentAt: new Date(), lastInboundAt: new Date(), profileCompletedAt: new Date(),
    contactPhone: phone.startsWith("+") ? phone : null, contactPhoneSource: phone.startsWith("+") ? "channel" : null, ...userFields,
  });
  await db().insert(schema.profileAnswers).values(Object.entries(answers).map(([questionKey, value]) => ({ phone, questionKey, value, source: "asked", confidence: 0.95 })));
  await rescoreLead(phone);
}

export async function outbound(phone: string) {
  const rows = await db().select().from(schema.messages).where(sql`${schema.messages.phone} = ${phone} AND ${schema.messages.direction} = 'outbound'`).orderBy(schema.messages.createdAt);
  return rows.map((r) => r.rawText ?? "");
}

export async function inbound(phone: string, text: string, type = "text", extra: Partial<typeof schema.messages.$inferInsert> = {}) {
  // Mirrors ingest: on phone-number channels the identity is the contact number.
  const contact = phone.startsWith("+") ? { contactPhone: phone, contactPhoneSource: "channel" } : {};
  await db().insert(schema.users).values({ phone, lastInboundAt: new Date(), ...contact }).onConflictDoUpdate({ target: schema.users.phone, set: { lastInboundAt: new Date() } });
  const [m] = await db().insert(schema.messages).values({ phone, direction: "inbound", type, rawText: text, waMessageId: `wa-${crypto.randomUUID()}`, ...extra }).returning();
  return m!;
}
