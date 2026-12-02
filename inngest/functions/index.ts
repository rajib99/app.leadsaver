import { eq } from "drizzle-orm";
import { NonRetriableError } from "inngest";
import { inngest } from "@/inngest/client";
import { bookingSettings, markReminded, reminderFor } from "@/lib/booking";
import { runAgentTurn } from "@/lib/conversation/agent";
import { askForNotifications } from "@/lib/conversation/notify";
import { flushOutboundQueue, sendQueued, sendToUser } from "@/lib/conversation/outbound";
import {
  askToRetype, attachmentNotRead, embedMessage, isPermanentMediaError, markProcessed, messageText, preflight, storeMedia, transcribeMessage,
} from "@/lib/conversation/pipeline";
import { db, schema } from "@/lib/db";
import { drainGatewayEraseQueue } from "@/lib/safety";
import { msg } from "@/lib/settings";

/** Every inbound message, per-lead in order. Step outputs carry ids and flags, never message text. */
export const messageReceived = inngest.createFunction(
  {
    id: "message-received",
    retries: 2,
    concurrency: { key: "event.data.phone", limit: 1 },
    triggers: [{ event: "wa/message.received" }],
  },
  async ({ event, step }) => {
    const { messageId, phone } = event.data as { messageId: string; phone: string };

    const action = await step.run("preflight", () => preflight(messageId));
    if (action === "done") return { action };

    // Photos and files are not read; answers come from the conversation.
    if (action === "attachment") {
      await step.run("attachment-not-read", () => attachmentNotRead(messageId));
      return { action };
    }

    if (action === "voice") {
      let usable = false;
      try {
        // Only network hiccups are worth a retry; a refused link or missing storage settings fail at once.
        const stored = await step.run("store-voice", () => storeMedia(messageId).catch((err) => {
          throw isPermanentMediaError(err) ? new NonRetriableError(err.message, { cause: err }) : err;
        }));
        if (!stored) return { action, stored };
        usable = await step.run("transcribe", () => transcribeMessage(messageId));
      } catch {
        usable = false; // retries exhausted
      }
      if (!usable) {
        await step.run("ask-retype", () => askToRetype(messageId));
        return { action, usable };
      }
    }

    let turn: Awaited<ReturnType<typeof runAgentTurn>> | null = null;
    try {
      turn = await step.run("agent-turn", async () => {
        const [m] = await db().select().from(schema.messages).where(eq(schema.messages.id, messageId));
        if (!m) return null; // the lead was removed while this was queued
        return runAgentTurn(phone, messageId, messageText(m));
      });
    } catch {
      await step.run("fallback-reply", async () => sendToUser(phone, await msg("fallback"), { dedupeKey: `fallback-${messageId}` }));
    }
    if (turn) {
      const { replyKey } = turn;
      await step.run("send-reply", () => sendQueued(replyKey, { requestPhone: turn!.requestPhone }));
      // A natural pause to ask whether we may message them later (Messenger one-time notifications).
      await step.run("ask-notify", () => askForNotifications(phone));
    }
    await step.run("mark-processed", () => markProcessed(messageId));
    if (turn) await step.sendEvent("embed", { name: "message/embed", data: { messageId } });
    return { action };
  },
);

/** Embeddings run in the background, one at a time, to protect a small VPS. */
export const embedMessageFn = inngest.createFunction(
  { id: "embed-message", retries: 2, concurrency: { limit: 1 }, triggers: [{ event: "message/embed" }] },
  async ({ event, step }) => {
    const { messageId } = event.data as { messageId: string };
    return step.run("embed", () => embedMessage(messageId));
  },
);

/**
 * A reminder some hours before each appointment. Sleeps until then and re-reads the appointment, so a cancelled
 * or rescheduled one (a new appointment row with its own reminder) is simply skipped.
 */
export function reminderTime(startsAt: Date, bookedAt: Date, hoursBefore: number): Date | null {
  const usual = new Date(startsAt.getTime() - hoursBefore * 3600_000);
  if (usual.getTime() > bookedAt.getTime()) return usual;
  // Booked inside the reminder window: the confirmation just went out, so remind shortly before instead, if there is time.
  const late = new Date(startsAt.getTime() - 2 * 3600_000);
  return late.getTime() - bookedAt.getTime() >= 3600_000 ? late : null;
}

export const appointmentReminder = inngest.createFunction(
  { id: "appointment-reminder", retries: 3, triggers: [{ event: "appointment/booked" }] },
  async ({ event, step }) => {
    const { appointmentId } = event.data as { appointmentId: string };
    const remindAt = await step.run("remind-at", async () => {
      const [row] = await db().select({ startsAt: schema.appointments.startsAt, createdAt: schema.appointments.createdAt }).from(schema.appointments).where(eq(schema.appointments.id, appointmentId));
      if (!row) return null;
      return reminderTime(row.startsAt, row.createdAt, (await bookingSettings()).reminder_hours_before)?.toISOString() ?? null;
    });
    if (!remindAt) return { reminded: false };
    if (new Date(remindAt).getTime() > Date.now()) await step.sleepUntil("wait-for-reminder", remindAt);
    return step.run("remind", async () => {
      const reminder = await reminderFor(appointmentId);
      if (!reminder) return { reminded: false };
      const outcome = await sendToUser(reminder.phone, reminder.text, { dedupeKey: `reminder-${appointmentId}`, template: "appointment_reminder", deferOnFailure: true });
      await markReminded(appointmentId);
      return { reminded: outcome };
    });
  },
);

/** Catches what was left behind while the channel was down: unsent messages and unfinished erasures. */
export const outboundQueue = inngest.createFunction(
  { id: "outbound-queue", concurrency: { limit: 1 }, triggers: [{ cron: "*/2 * * * *" }] },
  async ({ step }) => {
    const erased = await step.run("gateway-erasures", () => drainGatewayEraseQueue());
    const flushed = await step.run("flush", () => flushOutboundQueue());
    return { erased, ...flushed };
  },
);

export const functions = [outboundQueue, messageReceived, embedMessageFn, appointmentReminder];
