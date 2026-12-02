"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { AuthError } from "next-auth";
import { z } from "zod";
import { signIn, signOut } from "@/auth";
import { requireRole } from "@/lib/admin-auth";
import { audit } from "@/lib/audit";
import { attempt, type ActionResult } from "@/lib/action-result";
import { cancelAppointment } from "@/lib/booking";
import { applyMessengerProfile } from "@/lib/channel/messenger";
import { connectSession, disconnectSession } from "@/lib/channel/openwa-session";
import { resumeHeldMessages } from "@/lib/conversation/ingest";
import { notificationTopics } from "@/lib/conversation/notification-tokens";
import { sendToUser } from "@/lib/conversation/outbound";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { eraseUser } from "@/lib/safety";
import { rescoreAll } from "@/lib/scoring";
import { getSetting, setSetting } from "@/lib/settings";
import { type BookingSettings, DEFAULT_MESSAGES, type ScoringRule } from "@/lib/settings-defaults";
import { isValidTimezone } from "@/lib/time";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const num = (f: FormData, k: string) => {
  const n = Number(f.get(k));
  if (!Number.isFinite(n) || String(f.get(k) ?? "").trim() === "") throw new Error(`${k}: enter a number`);
  return n;
};
const leadPath = (phone: string) => `/admin/leads/${encodeURIComponent(phone)}`;

export async function loginAction(_prev: string | null, form: FormData): Promise<string | null> {
  try {
    await signIn("credentials", { email: str(form, "email"), password: String(form.get("password") ?? ""), redirectTo: "/admin" });
    return null;
  } catch (err) {
    if (err instanceof AuthError) return "Incorrect email or password.";
    throw err; // includes the redirect Next.js uses on success
  }
}

export async function logoutAction() {
  await signOut({ redirectTo: "/admin/login" });
}

// ---- Inbox (owner, agent) ----
export async function resolveEscalationAction(form: FormData): Promise<ActionResult> {
  return attempt("Marked as resolved", async () => {
    const { email } = await requireRole("owner", "agent");
    const id = z.string().uuid().parse(str(form, "id"));
    await db().update(schema.escalations).set({ status: "resolved", resolvedBy: email, resolvedAt: new Date() }).where(eq(schema.escalations.id, id));
    await audit(email, "escalation.resolved", "escalation", id);
    revalidatePath("/admin/inbox");
  });
}

// ---- Leads (owner, agent) ----
const STAGES = ["new", "contacted", "appointment", "won", "lost"] as const;

export async function setStageAction(form: FormData): Promise<ActionResult> {
  return attempt("Stage updated", async () => {
    const { email } = await requireRole("owner", "agent");
    const phone = str(form, "phone");
    const stage = z.enum(STAGES).parse(str(form, "stage"));
    await db().update(schema.users).set({ stage, updatedAt: new Date() }).where(eq(schema.users.phone, phone));
    await audit(email, "lead.stage_changed", "user", phone, { stage });
    revalidatePath(leadPath(phone));
    revalidatePath("/admin/leads");
  });
}

export async function setBlockedAction(form: FormData): Promise<ActionResult> {
  return attempt("Block status changed", async () => {
    const { email } = await requireRole("owner");
    const phone = str(form, "phone");
    const blocked = str(form, "blocked") === "true";
    await db().update(schema.users).set({ blocked, updatedAt: new Date() }).where(eq(schema.users.phone, phone));
    await audit(email, blocked ? "user.blocked" : "user.unblocked", "user", phone);
    revalidatePath(leadPath(phone));
  });
}

export async function eraseUserAction(form: FormData): Promise<ActionResult> {
  return attempt("Lead erased", async () => {
    const { email } = await requireRole("owner");
    if (str(form, "confirm") !== "ERASE") throw new Error("Type ERASE in the box to confirm");
    await eraseUser(str(form, "phone"), email);
    revalidatePath("/admin/leads"); // the form sends the admin back to the list
  });
}

export async function endTakeoverAction(form: FormData): Promise<ActionResult> {
  return attempt("The assistant is back in charge", async () => {
    const { email } = await requireRole("owner", "agent");
    const phone = str(form, "phone");
    // In the past rather than null, so the assistant announces it is back on the next message.
    await db().update(schema.users).set({ humanUntil: new Date(Date.now() - 1000) }).where(eq(schema.users.phone, phone));
    await audit(email, "conversation.takeover_ended", "user", phone);
    revalidatePath(leadPath(phone));
  });
}

// ---- Bookings (owner, agent) ----
export async function setAppointmentStatusAction(form: FormData): Promise<ActionResult> {
  return attempt("Appointment updated", async () => {
    const { email } = await requireRole("owner", "agent");
    const id = z.string().uuid().parse(str(form, "id"));
    const status = z.enum(["completed", "no_show", "cancelled"]).parse(str(form, "status"));
    if (status === "cancelled") {
      const res = await cancelAppointment(id, "team", email);
      if (!res.ok) throw new Error(res.error);
      // Tell the lead. Outside the messaging window this needs an approved template, else it is logged as skipped.
      await sendToUser(res.appointment.phone, res.note, { dedupeKey: `cancel-${id}`, template: "appointment_update", deferOnFailure: true });
    } else {
      await db().update(schema.appointments).set({ status, updatedAt: new Date() }).where(eq(schema.appointments.id, id));
      await audit(email, `appointment.${status}`, "appointment", id);
    }
    revalidatePath("/admin/bookings");
  });
}

export async function saveAppointmentNotesAction(form: FormData): Promise<ActionResult> {
  return attempt("Notes saved", async () => {
    const { email } = await requireRole("owner", "agent");
    const id = z.string().uuid().parse(str(form, "id"));
    await db().update(schema.appointments).set({ notes: str(form, "notes").slice(0, 2000) || null, updatedAt: new Date() }).where(eq(schema.appointments.id, id));
    await audit(email, "appointment.notes_updated", "appointment", id);
    revalidatePath("/admin/bookings");
  });
}

// ---- Channel (owner) ----
export async function connectWhatsAppAction(): Promise<ActionResult> {
  return attempt("Connection started", async () => {
    const { email } = await requireRole("owner");
    await connectSession();
    await audit(email, "whatsapp.connect");
    revalidatePath("/admin/channel");
  });
}

export async function disconnectWhatsAppAction(form: FormData): Promise<ActionResult> {
  return attempt("Unlinked", async () => {
    const { email } = await requireRole("owner");
    if (str(form, "confirm") !== "UNLINK") throw new Error("Type UNLINK in the box to confirm");
    await disconnectSession();
    await audit(email, "whatsapp.disconnect");
    revalidatePath("/admin/channel");
  });
}

export async function saveAllowlistAction(form: FormData): Promise<ActionResult> {
  return attempt("Allowlist saved", async () => {
    const { email } = await requireRole("owner");
    const phones = [...new Set(str(form, "allowlist").split(/[\s,]+/).filter(Boolean).map((p) => {
      const phone = `+${p.replace(/\D/g, "")}`;
      if (!/^\+\d{8,15}$/.test(phone)) throw new Error(`Not a valid international phone number: ${p}`);
      return phone;
    }))];
    const enabled = form.get("enabled") === "on";
    await setSetting("live_allowlist", phones);
    await setSetting("live_allowlist_enabled", enabled);
    await audit(email, "whatsapp.allowlist_updated", "settings", "live_allowlist", { count: phones.length, enabled });
    revalidatePath("/admin/channel");
  });
}

export async function setBotPausedAction(form: FormData): Promise<ActionResult> {
  return attempt("Assistant status changed", async () => {
    const { email } = await requireRole("owner");
    const paused = z.enum(["true", "false"]).parse(str(form, "paused")) === "true";
    await setSetting("bot_paused", paused);
    await audit(email, paused ? "bot.paused" : "bot.resumed");
    if (!paused) await resumeHeldMessages();
    revalidatePath("/admin/channel");
  });
}

export async function applyMessengerSetupAction(): Promise<ActionResult> {
  return attempt("Messenger setup applied", async () => {
    const { email } = await requireRole("owner");
    await applyMessengerProfile(env.publicUrl());
    await audit(email, "messenger.profile_applied");
    revalidatePath("/admin/channel");
  });
}

export async function saveTakeoverHoursAction(form: FormData): Promise<ActionResult> {
  return attempt("Saved", async () => {
    const { email } = await requireRole("owner");
    const hours = z.number().min(1).max(168).parse(num(form, "human_takeover_hours"));
    await setSetting("human_takeover_hours", hours);
    await audit(email, "settings.takeover_updated", "settings", "human_takeover_hours", { hours });
    revalidatePath("/admin/channel");
  });
}

// ---- Question bank (owner) ----
function parseJson(text: string, label: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
}

const FIELD_TYPES = ["text", "number", "select", "multiselect", "range", "email"] as const;

function questionFields(form: FormData) {
  return {
    text: z.string().min(1).parse(str(form, "text")),
    fieldType: z.enum(FIELD_TYPES).parse(str(form, "field_type")),
    options: parseJson(str(form, "options"), "options"),
    askCondition: parseJson(str(form, "ask_condition"), "ask condition"),
    required: form.get("required") === "on",
    active: form.get("active") === "on",
  };
}

export async function createQuestionAction(form: FormData): Promise<ActionResult> {
  return attempt("Question added", async () => {
    const { email } = await requireRole("owner");
    const key = z.string().regex(/^[a-z][a-z0-9_]*$/, "key: lowercase letters, digits and _ only").parse(str(form, "key"));
    const [{ max }] = (await db().select({ max: sql<number>`coalesce(max("order"), 0)::int` }).from(schema.questions)) as [{ max: number }];
    await db().insert(schema.questions).values({ key, order: max + 10, ...questionFields(form) });
    await audit(email, "question.created", "question", key);
    revalidatePath("/admin/questions");
  });
}

export async function updateQuestionAction(form: FormData): Promise<ActionResult> {
  return attempt("Question saved", async () => {
    const { email } = await requireRole("owner");
    const key = str(form, "key");
    const fields = questionFields(form);
    await db().update(schema.questions).set(fields).where(eq(schema.questions.key, key));
    await audit(email, "question.updated", "question", key, fields);
    revalidatePath("/admin/questions");
  });
}

export async function deleteQuestionAction(form: FormData): Promise<ActionResult> {
  return attempt("Question deleted", async () => {
    const { email } = await requireRole("owner");
    const key = str(form, "key");
    await db().delete(schema.questions).where(eq(schema.questions.key, key));
    await audit(email, "question.deleted", "question", key);
    revalidatePath("/admin/questions");
  });
}

export async function moveQuestionAction(form: FormData): Promise<ActionResult> {
  return attempt("Order changed", async () => {
    const { email } = await requireRole("owner");
    const key = str(form, "key");
    const direction = z.enum(["up", "down"]).parse(str(form, "direction"));
    const all = await db().select().from(schema.questions).orderBy(schema.questions.order);
    const i = all.findIndex((q) => q.key === key);
    const j = direction === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= all.length) return;
    const a = all[i]!;
    const b = all[j]!;
    await db().transaction(async (tx) => {
      await tx.update(schema.questions).set({ order: b.order }).where(eq(schema.questions.key, a.key));
      await tx.update(schema.questions).set({ order: a.order }).where(eq(schema.questions.key, b.key));
    });
    await audit(email, "question.reordered", "question", key, { direction });
    revalidatePath("/admin/questions");
  });
}

// ---- Business, scoring and booking (owner) ----
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, for example 09:00");
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export async function saveBusinessSettingsAction(form: FormData): Promise<ActionResult> {
  return attempt("Settings saved", async () => {
    const { email } = await requireRole("owner");
    const tz = str(form, "timezone");
    if (!isValidTimezone(tz)) throw new Error(`Unknown timezone: ${tz} (use an IANA name such as America/New_York)`);
    const cc = str(form, "default_country_code");
    if (!/^\+\d{1,4}$/.test(cc)) throw new Error("Default country code must look like +1 or +44");
    const next = {
      business_name: z.string().min(1).max(100).parse(str(form, "business_name")),
      assistant_name: z.string().min(1).max(40).parse(str(form, "assistant_name")),
      timezone: tz,
      default_country_code: cc,
      lead_tiers: {
        hot: z.number().min(0).max(100).parse(num(form, "tier_hot")),
        warm: z.number().min(0).max(100).parse(num(form, "tier_warm")),
      },
    };
    if (next.lead_tiers.warm > next.lead_tiers.hot) throw new Error("The warm threshold must be at or below the hot threshold");
    for (const [key, value] of Object.entries(next)) await setSetting(key, value);
    await audit(email, "settings.business_updated", "settings", "business", next);
    await rescoreAll();
    revalidatePath("/admin/settings");
  });
}

export async function saveScoringAction(form: FormData): Promise<ActionResult> {
  return attempt("Scoring rules saved and all leads rescored", async () => {
    const { email } = await requireRole("owner");
    const rules = z.array(z.union([
      z.object({ key: z.string().min(1), type: z.literal("map"), points: z.record(z.string(), z.number()) }),
      z.object({ key: z.string().min(1), type: z.literal("answered"), points: z.number() }),
      z.object({ key: z.string().min(1), type: z.literal("range"), ranges: z.array(z.object({ min: z.number(), max: z.number(), points: z.number() })) }),
    ])).parse(parseJson(str(form, "lead_scoring"), "scoring rules")) as ScoringRule[];
    await setSetting("lead_scoring", rules);
    const n = await rescoreAll();
    await audit(email, "settings.scoring_updated", "settings", "lead_scoring", { rules: rules.length, rescored: n });
    revalidatePath("/admin/settings");
  });
}

export async function saveBookingAction(form: FormData): Promise<ActionResult> {
  return attempt("Booking settings saved", async () => {
    const { email } = await requireRole("owner");
    const current = await getSetting<BookingSettings>("booking");
    const types = z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]*$/), label: z.string().min(1), minutes: z.number().int().min(5).max(480) })).min(1)
      .parse(parseJson(str(form, "appointment_types"), "appointment types"));
    const defaultType = str(form, "default_type");
    if (!types.some((t) => t.key === defaultType)) throw new Error("The default type must be one of the appointment type keys");
    const hours = Object.fromEntries(DAYS.map((d) => {
      if (form.get(`${d}_open`) !== "on") return [d, null];
      const from = hm.parse(str(form, `${d}_from`));
      const to = hm.parse(str(form, `${d}_to`));
      if (to <= from) throw new Error(`${d}: closing time must be after opening time`);
      return [d, [from, to]];
    })) as BookingSettings["hours"];
    const next: BookingSettings = {
      ...current,
      enabled: form.get("enabled") === "on",
      min_score_to_offer: z.number().min(0).max(100).parse(num(form, "min_score_to_offer")),
      appointment_types: types,
      default_type: defaultType,
      type_by_answer: z.object({ key: z.string(), map: z.record(z.string(), z.string()) }).parse(parseJson(str(form, "type_by_answer"), "type by answer")),
      hours,
      slot_step_minutes: z.number().int().min(5).max(240).parse(num(form, "slot_step_minutes")),
      days_ahead: z.number().int().min(1).max(90).parse(num(form, "days_ahead")),
      min_notice_hours: z.number().min(0).max(168).parse(num(form, "min_notice_hours")),
      capacity: z.number().int().min(1).max(100).parse(num(form, "capacity")),
      offer_count: z.number().int().min(1).max(9).parse(num(form, "offer_count")),
      reminder_hours_before: z.number().min(0).max(168).parse(num(form, "reminder_hours_before")),
    };
    await setSetting("booking", next);
    await audit(email, "settings.booking_updated", "settings", "booking", next);
    revalidatePath("/admin/settings");
  });
}

// ---- Templates and messages (owner) ----
const TEMPLATE_KEYS = ["appointment_confirmation", "appointment_reminder", "appointment_update", "lead_followup"];

export async function saveTemplatesAction(form: FormData): Promise<ActionResult> {
  return attempt("Templates and limits saved", async () => {
    const { email } = await requireRole("owner");
    const next = {
      rate_limit_per_minute: z.number().int().positive().parse(num(form, "rate_limit_per_minute")),
      rate_limit_per_day: z.number().int().positive().parse(num(form, "rate_limit_per_day")),
      template_language: str(form, "template_language") || "en",
      templates: Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, str(form, `template_${k}`)])),
      messenger_templates: Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, str(form, `mtemplate_${k}`)])),
      messenger_greeting: str(form, "messenger_greeting").slice(0, 160),
      notification_topics: Object.fromEntries(Object.entries(await notificationTopics()).map(([k, t]) => {
        const title = str(form, `otn_${k}_title`) || t.title;
        if (title.length > 65) throw new Error(`${k}: title over 65 characters`);
        return [k, { enabled: form.get(`otn_${k}_enabled`) === "on", title, message: str(form, `otn_${k}_message`) || t.message }];
      })),
    };
    for (const [key, value] of Object.entries(next)) await setSetting(key, value);
    await audit(email, "settings.templates_updated", "settings", "templates", next);
    revalidatePath("/admin/templates");
  });
}

export async function saveMessagesAction(form: FormData): Promise<ActionResult> {
  return attempt("Messages saved", async () => {
    const { email } = await requireRole("owner");
    const messages = Object.fromEntries(Object.keys(DEFAULT_MESSAGES).map((k) => [k, String(form.get(`msg_${k}`) ?? "").trim() || DEFAULT_MESSAGES[k as keyof typeof DEFAULT_MESSAGES]]));
    await setSetting("messages", messages);
    await setSetting("system_prompt", str(form, "system_prompt"));
    await setSetting("gate_interpret_prompt", str(form, "gate_interpret_prompt"));
    await audit(email, "settings.messages_updated", "settings", "messages");
    revalidatePath("/admin/templates");
  });
}
