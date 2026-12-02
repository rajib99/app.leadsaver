import { eq } from "drizzle-orm";
import { getChannel } from "@/lib/channel";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { upcomingAppointment } from "@/lib/booking";
import { pendingContactStep } from "./contact";
import { notificationTopics, tokenHistory } from "./notification-tokens";
import { sendToUser, type SendOutcome } from "./outbound";

/** Messenger caps the opt-in card's title at 65 characters. */
const TITLE_MAX = 65;

/**
 * At a natural pause (qualification done, or an appointment booked), asks once whether we may message the person later:
 * about their appointment when they have one, otherwise for an agent's follow-up.
 * One card per turn, for the first topic with no live token, and never twice for the same token: an ignored
 * request is not repeated until the person has given and spent a token.
 */
export async function askForNotifications(phone: string): Promise<SendOutcome | "none"> {
  const channel = getChannel();
  if (!channel.requestNotification || !channel.enforcesServiceWindow) return "none";
  const d = db();
  const [user] = await d.select().from(schema.users).where(eq(schema.users.phone, phone));
  if (!user || user.status !== "active" || user.blocked || !user.qualifiedAt || pendingContactStep(user)) return "none";

  const topics = await notificationTopics();
  const wanted = (await upcomingAppointment(phone)) ? ["appointment_updates"] : ["follow_up"];
  const now = Date.now();
  for (const topic of wanted) {
    const cfg = topics[topic];
    if (!cfg?.enabled || !cfg.title.trim()) continue;
    const history = await tokenHistory(phone, topic);
    if (history.some((t) => !t.usedAt && t.expiresAt.getTime() > now)) continue;
    const dedupeKey = `otnreq-${topic}-${phone}-${history.length}`;
    const [asked] = await d.select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.dedupeKey, dedupeKey));
    if (asked) continue;
    try {
      return await sendToUser(phone, cfg.title.trim().slice(0, TITLE_MAX), { dedupeKey, notificationRequest: topic });
    } catch (err) {
      // Optional, so never worth a retry; and it must not sit in the outbound queue, which would send it as text.
      logger.warn({ err }, "notification opt-in request failed");
      await d.update(schema.messages).set({ status: "failed", statusAt: new Date() }).where(eq(schema.messages.dedupeKey, dedupeKey));
      return "failed";
    }
  }
  return "none";
}
