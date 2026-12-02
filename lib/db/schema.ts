import { sql } from "drizzle-orm";
import {
  bigint, boolean, customType, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

const vector384 = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector(384)",
  toDriver: (v) => `[${v.join(",")}]`,
  fromDriver: (v) => JSON.parse(v) as number[],
});

const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();
const phoneFk = (name: string) => text(name).notNull().references(() => users.phone, { onDelete: "cascade", onUpdate: "cascade" });

/** Times the system offered for booking, so a reply such as "2" can be read without the LLM. */
export type OfferedSlots = { type: string; starts: string[]; at: string };

/** One row per lead (a person chatting with the assistant). */
export const users = pgTable("users", {
  // The channel's identity for this person: E.164 on WhatsApp and the simulator, "fb:<PSID>" on Messenger.
  phone: text("phone").primaryKey(),
  name: text("name"),
  email: text("email"),
  // new → awaiting_consent → active; consent_declined and deleted are terminal until they write again.
  status: text("status").notNull().default("new"),
  consentAt: ts("consent_at"),
  blocked: boolean("blocked").notNull().default(false),
  // All required qualification questions are answered.
  profileComplete: boolean("profile_complete").notNull().default(false),
  profileCompletedAt: ts("profile_completed_at"),
  lastInboundAt: ts("last_inbound_at"),
  // The number the team calls. From the channel (WhatsApp) or Messenger's share button, or typed.
  contactPhone: text("contact_phone"),
  contactPhoneSource: text("contact_phone_source"), // channel | messenger_profile | typed
  // Deterministic lead score (0-100) and tier, recomputed whenever an answer changes. The LLM never sets these.
  leadScore: integer("lead_score").notNull().default(0),
  leadTier: text("lead_tier").notNull().default("cold"), // hot | warm | cold
  // Set once the closing step (booking offer or hand-off) has been sent.
  qualifiedAt: ts("qualified_at"),
  offeredSlots: jsonb("offered_slots").$type<OfferedSlots>(),
  // Pipeline stage for the team: new | contacted | appointment | won | lost.
  stage: text("stage").notNull().default("new"),
  // A person replied from the Page inbox: the assistant stays quiet for this user until then.
  humanUntil: ts("human_until"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("users_tier_idx").on(t.leadTier, t.leadScore),
  index("users_created_idx").on(t.createdAt),
]);

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  phone: phoneFk("phone"),
  direction: text("direction").notNull(), // inbound | outbound
  type: text("type").notNull(), // text | voice | image | document | template | notification | optin_request | other
  rawText: text("raw_text"),
  transcript: text("transcript"),
  mediaKey: text("media_key"),
  mediaId: text("media_id"),
  // Set only from the channel's phone-sharing control, never parsed from typed text.
  sharedPhone: text("shared_phone"),
  mediaMime: text("media_mime"),
  waMessageId: text("wa_message_id").unique(),
  dedupeKey: text("dedupe_key").unique(),
  // outbound: queued → sent → delivered → read | failed | skipped_window. inbound: received
  status: text("status").notNull().default("received"),
  statusAt: ts("status_at"),
  processedAt: ts("processed_at"),
  usageSeconds: doublePrecision("usage_seconds"),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  cachedTokens: integer("cached_tokens"),
  createdAt: createdAt(),
}, (t) => [index("messages_phone_created_idx").on(t.phone, t.createdAt)]);

export const messageEmbeddings = pgTable("message_embeddings", {
  messageId: uuid("message_id").primaryKey().references(() => messages.id, { onDelete: "cascade" }),
  phone: phoneFk("phone"),
  embedding: vector384("embedding").notNull(),
  createdAt: createdAt(),
}, (t) => [
  index("message_embeddings_phone_idx").on(t.phone),
  index("message_embeddings_hnsw_idx").using("hnsw", sql`${t.embedding} vector_cosine_ops`),
]);

export const questions = pgTable("questions", {
  key: text("key").primaryKey(),
  text: text("text").notNull(),
  fieldType: text("field_type").notNull(), // text | number | select | multiselect | range | email
  options: jsonb("options").$type<unknown>(),
  order: integer("order").notNull().default(0),
  required: boolean("required").notNull().default(true),
  active: boolean("active").notNull().default(true),
  askCondition: jsonb("ask_condition").$type<unknown>(),
});

export const profileAnswers = pgTable("profile_answers", {
  id: uuid("id").primaryKey().defaultRandom(),
  phone: phoneFk("phone"),
  questionKey: text("question_key").notNull(),
  value: jsonb("value").$type<unknown>().notNull(),
  source: text("source").notNull(), // asked | volunteered | inferred
  confidence: doublePrecision("confidence").notNull(),
  confirmAskedAt: ts("confirm_asked_at"),
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("profile_answers_phone_key_idx").on(t.phone, t.questionKey),
  index("profile_answers_key_idx").on(t.questionKey),
]);

export const appointments = pgTable("appointments", {
  id: uuid("id").primaryKey().defaultRandom(),
  phone: phoneFk("phone"),
  type: text("type").notNull(), // a key of booking.appointment_types
  startsAt: ts("starts_at").notNull(),
  endsAt: ts("ends_at").notNull(),
  status: text("status").notNull().default("booked"), // booked | cancelled | completed | no_show
  cancelledBy: text("cancelled_by"), // lead | team | system
  notes: text("notes"),
  reminderSentAt: ts("reminder_sent_at"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("appointments_starts_idx").on(t.startsAt),
  index("appointments_phone_idx").on(t.phone, t.status),
  // A lead has at most one upcoming booking at a time; rescheduling replaces it.
  uniqueIndex("appointments_one_booked_per_lead_idx").on(t.phone).where(sql`${t.status} = 'booked'`),
]);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const adminUsers = pgTable("admin_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull(), // owner | agent
  createdAt: createdAt(),
});

export const auditLog = pgTable("audit_log", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  entity: text("entity"),
  entityId: text("entity_id"),
  details: jsonb("details").$type<unknown>(),
  createdAt: createdAt(),
}, (t) => [index("audit_log_created_idx").on(t.createdAt)]);

/** The team's inbox: requests for a human, new hot leads, and new bookings. */
export const escalations = pgTable("escalations", {
  id: uuid("id").primaryKey().defaultRandom(),
  phone: phoneFk("phone"),
  kind: text("kind").notNull(), // human | hot_lead | booking | injection
  reason: text("reason").notNull(),
  status: text("status").notNull().default("open"), // open | resolved
  resolvedBy: text("resolved_by"),
  resolvedAt: ts("resolved_at"),
  createdAt: createdAt(),
}, (t) => [index("escalations_status_idx").on(t.status, t.createdAt)]);

/** Messenger One-Time Notification tokens: each allows one message outside the 24-hour window on its topic. */
export const notificationTokens = pgTable("notification_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  phone: phoneFk("phone"),
  topic: text("topic").notNull(), // appointment_updates | follow_up
  token: text("token").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: createdAt(),
}, (t) => [
  // A newer opt-in replaces the unused token rather than stacking up.
  uniqueIndex("notification_tokens_one_unused_idx").on(t.phone, t.topic).where(sql`${t.usedAt} IS NULL`),
]);
