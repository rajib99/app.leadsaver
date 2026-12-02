import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { ToolDefinition } from "@/lib/ai";
import { availableSlots, bookAppointment, bookingSettings, cancelAppointment, defaultTypeFor, upcomingAppointment } from "@/lib/booking";
import { db, schema } from "@/lib/db";
import { loadAnswers, loadQuestions, pendingQuestions, saveAnswer } from "@/lib/profile";
import { escalate } from "@/lib/safety";
import { timezone } from "@/lib/settings";
import { formatWhen } from "@/lib/time";

const jsonValue = z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()])), z.object({ min: z.number(), max: z.number() })]);

/** Note: no tool can read another lead or change identity. The phone comes from the server, never from the model. */
export const TOOL_SCHEMAS = {
  save_answer: {
    description: "Save one qualification answer the user gave, asked or volunteered. Call once per fact.",
    schema: z.object({
      question_key: z.string().min(1),
      value: jsonValue,
      source: z.enum(["asked", "volunteered", "inferred"]),
      confidence: z.number().min(0).max(1),
    }),
  },
  get_next_question: {
    description: "Get the next qualification questions to ask, in priority order. Ask at most 2 per reply.",
    schema: z.object({}),
  },
  get_available_slots: {
    description: "List open appointment times. Optionally for one date (YYYY-MM-DD, in the business timezone) and/or part of day. Show the user the 'when' text, numbered; keep the 'start' values to book with.",
    schema: z.object({
      type: z.string().optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      part_of_day: z.enum(["morning", "afternoon", "evening"]).optional(),
    }),
  },
  book_appointment: {
    description: "Book an appointment at a start time returned by get_available_slots or listed in booking.offered_slots. Use reschedule=true to move an existing appointment.",
    schema: z.object({ type: z.string().optional(), start: z.string().min(10), reschedule: z.boolean().optional() }),
  },
  cancel_appointment: {
    description: "Cancel the user's upcoming appointment (booking.appointment), only when they clearly ask to cancel.",
    schema: z.object({ appointment_id: z.string().uuid() }),
  },
  escalate_to_human: {
    description: "Hand the conversation to a person on the team.",
    schema: z.object({ reason: z.string().min(1) }),
  },
};

export type ToolName = keyof typeof TOOL_SCHEMAS;

export const TOOL_DEFINITIONS: ToolDefinition[] = Object.entries(TOOL_SCHEMAS).map(([name, t]) => ({
  type: "function",
  function: { name, description: t.description, parameters: z.toJSONSchema(t.schema) as Record<string, unknown> },
}));

export type TurnState = {
  phone: string;
  messageId: string;
  userText: string;
  profileChanged: boolean;
  profileCompleted: boolean;
  /** An appointment was booked, moved or cancelled this turn. */
  bookingChanged: boolean;
};

export async function executeTool(name: ToolName, args: unknown, turn: TurnState): Promise<unknown> {
  const { phone } = turn;
  switch (name) {
    case "save_answer": {
      const a = TOOL_SCHEMAS.save_answer.schema.parse(args);
      const res = await saveAnswer({ phone, questionKey: a.question_key, value: a.value, source: a.source, confidence: a.confidence, messageId: turn.messageId });
      if (res.ok) {
        turn.profileChanged ||= res.profileChanged;
        turn.profileCompleted ||= res.profileCompleted;
        return { ok: true, stored: res.stored, profile_complete: res.profileComplete };
      }
      return res;
    }
    case "get_next_question": {
      const [questions, answers] = await Promise.all([loadQuestions(), loadAnswers(phone)]);
      const next = pendingQuestions(questions, answers).slice(0, 2);
      return { questions: next.map((q) => ({ key: q.key, text: q.text, type: q.fieldType, options: q.options })), profile_complete: next.length === 0 };
    }
    case "get_available_slots": {
      const a = TOOL_SCHEMAS.get_available_slots.schema.parse(args);
      const [cfg, tz] = await Promise.all([bookingSettings(), timezone()]);
      if (!cfg.enabled) return { ok: false, error: "booking is turned off; offer to have an agent call instead" };
      const type = a.type ?? (await defaultTypeFor(phone, cfg));
      const slots = await availableSlots({ type, date: a.date, partOfDay: a.part_of_day, limit: a.date || a.part_of_day ? 6 : cfg.offer_count, excludePhone: phone });
      // Remembered, so a short reply ("the 2nd") can be booked without the model.
      await db().update(schema.users).set({ offeredSlots: slots.length ? { type, starts: slots.map((s) => s.toISOString()), at: new Date().toISOString() } : null })
        .where(eq(schema.users.phone, phone));
      return { ok: true, type, slots: slots.map((s, i) => ({ n: i + 1, start: s.toISOString(), when: formatWhen(s, tz) })), note: slots.length ? undefined : "no open times match; suggest another day or offer an agent call-back" };
    }
    case "book_appointment": {
      const a = TOOL_SCHEMAS.book_appointment.schema.parse(args);
      const [user] = await db().select({ offered: schema.users.offeredSlots }).from(schema.users).where(eq(schema.users.phone, phone));
      const type = a.type ?? user?.offered?.type ?? (await defaultTypeFor(phone));
      const res = await bookAppointment(phone, type, a.start, { reschedule: a.reschedule });
      if (!res.ok) return res;
      turn.bookingChanged = true;
      return { ok: true, appointment_id: res.appointment.id, when: res.when, type: res.label, note: res.note };
    }
    case "cancel_appointment": {
      const a = TOOL_SCHEMAS.cancel_appointment.schema.parse(args);
      // Only the lead's own appointment.
      const [own] = await db().select({ id: schema.appointments.id }).from(schema.appointments)
        .where(and(eq(schema.appointments.id, a.appointment_id), eq(schema.appointments.phone, phone)));
      if (!own) return { ok: false, error: "no such appointment for this user", current: (await upcomingAppointment(phone))?.id ?? null };
      const res = await cancelAppointment(a.appointment_id, "lead", "user");
      if (res.ok) turn.bookingChanged = true;
      return res.ok ? { ok: true, note: res.note } : res;
    }
    case "escalate_to_human":
      return escalate(phone, TOOL_SCHEMAS.escalate_to_human.schema.parse(args).reason);
  }
}
