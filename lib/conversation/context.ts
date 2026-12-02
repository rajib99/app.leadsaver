import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { getEmbedder } from "@/lib/ai";
import { appointmentType, bookingSettings, upcomingAppointment } from "@/lib/booking";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { answersToValues, conditionMet, CONFIDENT, isSettled, loadAnswers, loadQuestions, pendingQuestions } from "@/lib/profile";
import { timezone } from "@/lib/settings";
import { dateKey, formatWhen } from "@/lib/time";
import { type ContactStep, pendingContactStep } from "./contact";

const { messages } = schema;

/** The model loading (or a busy CPU) must never hold up a reply; that turn simply goes without older memories. */
const QUERY_EMBED_BUDGET_MS = 2500;

export type AgentContext = {
  profile: Record<string, { value: unknown; confidence: number }>;
  profile_complete: boolean;
  /** "number" once every question is answered and the system is waiting for a phone number. */
  contact_step: ContactStep;
  questions: { key: string; text: string; type: string; options: unknown; answered: boolean }[];
  to_confirm: { question_key: string; value: unknown }[];
  /** While qualification is unfinished: the question to ask next, so a returning lead picks up where they left off. */
  next_question: { key: string; text: string } | null;
  booking: {
    enabled: boolean;
    now: string;
    today: string;
    timezone: string;
    appointment_types: { key: string; label: string; minutes: number }[];
    suggested_type: string | null;
    appointment: { appointment_id: string; type: string; label: string; when: string } | null;
    /** Times the system just listed for the lead, numbered from 1. */
    offered_slots: { n: number; start: string; when: string }[];
  };
  similar_past_messages: string[];
};

export type HistoryItem = { role: "user" | "assistant"; content: string };

export const historyText = (m: { rawText: string | null; transcript: string | null; direction: string; type: string }) => {
  // Outside the window only a generic alert went out; the user has not seen this message yet.
  if (m.type === "template" || m.type === "notification") return `[Only a short alert reached the user; NOT yet shown to them: ${m.rawText ?? ""}]`;
  // A tap-to-agree card, not something to answer: their reply is about the message before it.
  if (m.type === "optin_request") return null;
  return m.transcript ?? m.rawText ?? (m.type === "image" ? "[photo]" : m.type === "document" ? "[file]" : null);
};

export async function loadHistory(phone: string, excludeId: string) {
  const rows = await db().select().from(messages)
    .where(and(eq(messages.phone, phone), sql`${messages.id} <> ${excludeId}`, sql`${messages.status} <> 'skipped_window'`))
    .orderBy(desc(messages.createdAt)).limit(20);
  const ids = rows.map((r) => r.id);
  const items = rows.reverse().flatMap((m): HistoryItem[] => {
    const content = historyText(m);
    return content ? [{ role: m.direction === "inbound" ? "user" : "assistant", content }] : [];
  });
  return { items, ids };
}

/** Top older messages from pgvector. The query embedding is best-effort: memory must never block a reply. */
async function similarMessages(phone: string, text: string, excludeIds: string[]): Promise<string[]> {
  try {
    const vector = await Promise.race([
      getEmbedder().embed(text, "query"),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("query embedding over time budget")), QUERY_EMBED_BUDGET_MS)),
    ]);
    const rows = await db().select({ rawText: messages.rawText, transcript: messages.transcript })
      .from(schema.messageEmbeddings)
      .innerJoin(messages, eq(messages.id, schema.messageEmbeddings.messageId))
      .where(and(eq(schema.messageEmbeddings.phone, phone), excludeIds.length ? notInArray(schema.messageEmbeddings.messageId, excludeIds) : undefined))
      .orderBy(sql`${schema.messageEmbeddings.embedding} <=> ${`[${vector.join(",")}]`}::vector`)
      .limit(5);
    return rows.flatMap((r) => r.transcript ?? r.rawText ?? []);
  } catch (err) {
    logger.warn({ err }, "semantic memory unavailable for this turn");
    return [];
  }
}

export async function buildContext(phone: string, messageId: string, text: string) {
  const d = db();
  const [{ items, ids }, answers, questions, cfg, tz, appointment] = await Promise.all([
    loadHistory(phone, messageId), loadAnswers(phone), loadQuestions(), bookingSettings(), timezone(), upcomingAppointment(phone),
  ]);
  const [user] = await d.select().from(schema.users).where(eq(schema.users.phone, phone));
  const byKey = new Map(answers.map((a) => [a.questionKey, a]));
  const values = answersToValues(answers);
  const nextQuestion = user?.profileComplete ? undefined : pendingQuestions(questions, answers)[0];
  const typeKey = cfg.type_by_answer?.map?.[String(values[cfg.type_by_answer.key])] ?? cfg.default_type;
  const now = new Date();

  const context: AgentContext = {
    profile: Object.fromEntries(answers.map((a) => [a.questionKey, { value: a.value, confidence: a.confidence }])),
    profile_complete: !!user?.profileComplete,
    contact_step: pendingContactStep(user),
    // Only the questions that apply to this lead: a renter is never asked about mortgages.
    questions: questions.filter((q) => conditionMet(q.askCondition, values)).map((q) => ({ key: q.key, text: q.text, type: q.fieldType, options: q.options, answered: isSettled(byKey.get(q.key)) })),
    to_confirm: answers.filter((a) => a.confidence < CONFIDENT && !a.confirmAskedAt).map((a) => ({ question_key: a.questionKey, value: a.value })),
    next_question: nextQuestion ? { key: nextQuestion.key, text: nextQuestion.text } : null,
    booking: {
      enabled: cfg.enabled,
      now: formatWhen(now, tz),
      today: dateKey(now, tz),
      timezone: tz,
      appointment_types: cfg.appointment_types,
      suggested_type: appointmentType(cfg, typeKey) ? typeKey : null,
      appointment: appointment ? {
        appointment_id: appointment.id, type: appointment.type, label: appointmentType(cfg, appointment.type)?.label ?? appointment.type, when: formatWhen(appointment.startsAt, tz),
      } : null,
      offered_slots: (user?.offeredSlots?.starts ?? []).map((s, i) => ({ n: i + 1, start: s, when: formatWhen(new Date(s), tz) })),
    },
    similar_past_messages: await similarMessages(phone, text, ids),
  };
  return { context, history: items };
}

export async function markConfirmationsAsked(phone: string, keys: string[]) {
  if (!keys.length) return;
  await db().update(schema.profileAnswers).set({ confirmAskedAt: new Date() })
    .where(and(eq(schema.profileAnswers.phone, phone), inArray(schema.profileAnswers.questionKey, keys)));
}
