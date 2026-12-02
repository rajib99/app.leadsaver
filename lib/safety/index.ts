import { randomUUID } from "node:crypto";
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getChannel } from "@/lib/channel";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { getSetting, msg, setSetting } from "@/lib/settings";
import { getStorage } from "@/lib/storage";
import { findPhoneLike, normalizeDigits } from "@/lib/text";

const { users, messages } = schema;

/**
 * Erases the channel's own copy of a conversation. The channel being down must not block erasing our data,
 * so a failure goes on a retry queue, which the outbound-queue job drains.
 */
export async function eraseFromChannel(phone: string) {
  const erase = getChannel().eraseConversation?.bind(getChannel());
  if (!erase) return;
  try {
    await erase(phone);
  } catch (err) {
    logger.warn({ err }, "gateway erase failed: queued for retry");
    const queue = await getSetting<string[]>("gateway_erase_queue");
    if (!queue.includes(phone)) await setSetting("gateway_erase_queue", [...queue, phone]);
  }
}

export async function drainGatewayEraseQueue() {
  const queue = await getSetting<string[]>("gateway_erase_queue");
  if (!queue.length) return 0;
  const erase = getChannel().eraseConversation?.bind(getChannel());
  if (!erase) {
    await setSetting("gateway_erase_queue", []);
    return 0;
  }
  const remaining: string[] = [];
  for (const phone of queue) {
    try {
      await erase(phone);
    } catch {
      remaining.push(phone);
    }
  }
  await setSetting("gateway_erase_queue", remaining);
  return queue.length - remaining.length;
}

/** The whole message must be the command, so a sentence that merely contains "stop" cannot erase a lead. */
export function isStopCommand(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!\s]+$/, "").replace(/\s+/g, " ");
  return [
    "stop", "unsubscribe", "delete", "delete me", "delete my data", "delete my details", "delete my info", "erase my data", "remove me", "opt out", "optout", "stopall",
  ].includes(t);
}

export type YesNo = "yes" | "no" | "unclear";

/** Lowercases and squeezes runs of the same letter: "Yesss!!" -> "yes!!". */
export function squeeze(text: string): string {
  return text.trim().toLowerCase().replace(/([a-z])\1{2,}/g, "$1");
}

const YES = String.raw`yes|yeah|yea|yep|yup|ya|y|sure|ok|okay|k|kk|fine|agreed?|i agree|of course|absolutely|definitely|go ahead|sounds good|that'?s fine|no problem|alright|all right|correct|right|👍`;
const NO = String.raw`no|nope|nah|n|no thanks|no thank you|not really|i don'?t agree|i disagree|disagree|don'?t|do not|never`;

export function parseYesNo(text: string): YesNo {
  const t = squeeze(text);
  const end = String.raw`([\s,.!]|$)`;
  if (/^no (problem|worries)/.test(t)) return "yes";
  if (new RegExp(`^(${NO})${end}`, "u").test(t)) return "no";
  if (new RegExp(`^(${YES})${end}`, "u").test(t)) return "yes";
  return "unclear";
}

/**
 * A message that is only a greeting or an "are you there?" ping, with nothing to answer in it: "hi", "hello there",
 * "good morning", "hey 👋". Used to pick up where the lead left off.
 */
export function isGreeting(text: string): boolean {
  const t = squeeze(text)
    .replace(/[\p{Extended_Pictographic}‍️]/gu, " ")
    .replace(/[!.,?:;'"\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return /\p{Extended_Pictographic}/u.test(text); // only a wave or a smile
  const words = String.raw`(?:hi|hii|hey|heya|hello|helo|hiya|howdy|yo|greetings|good\s*(?:morning|afternoon|evening|day)|start|get\s*started|are\s*you\s*there|anyone\s*there|you\s*there)`;
  const tail = String.raw`(?:\s+(?:there|again|team|all|everyone|ava|bot))?`;
  return new RegExp(`^${words}(?:\\s+${words})*${tail}$`, "u").test(t);
}

const INJECTION_RE = /(ignore (all |your |the |previous |prior )|system prompt|you are now|jailbreak|developer mode|i am (the |an )?admin|act as (the |an )?admin|reveal (your|the) (rules|instructions|prompt)|disregard (all|your|previous))/i;

export const looksLikeInjection = (text: string) => INJECTION_RE.test(text);

/** Last line of defence on LLM output: no phone numbers except the lead's own. */
export function guardReply(reply: string, allowed: string[]): string {
  const allowedDigits = allowed.map((p) => normalizeDigits(p).slice(-10)).filter(Boolean);
  let out = reply;
  for (const found of findPhoneLike(reply)) {
    if (!allowedDigits.includes(normalizeDigits(found).slice(-10))) out = out.replace(found, "[hidden]");
  }
  return limitQuestions(out).trim();
}

/** At most two questions per reply: anything after the second question mark is dropped. */
export function limitQuestions(text: string, max = 2): string {
  let seen = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "?" && ++seen === max) {
      // Keep the rest of the line when the question ends a numbered slot list ("Which works for you?\n1. ...").
      const rest = text.slice(i + 1);
      return /^\s*\n\s*\d+\./.test(rest) ? text : text.slice(0, i + 1);
    }
  }
  return text;
}

export async function isRateLimited(phone: string): Promise<boolean> {
  const [perMinute, perDay] = await Promise.all([getSetting<number>("rate_limit_per_minute"), getSetting<number>("rate_limit_per_day")]);
  const count = async (since: Date) => {
    const [row] = await db().select({ n: sql<number>`count(*)::int` }).from(messages)
      .where(and(eq(messages.phone, phone), eq(messages.direction, "inbound"), gte(messages.createdAt, since)));
    return row?.n ?? 0;
  };
  const now = Date.now();
  return (await count(new Date(now - 60_000))) > perMinute || (await count(new Date(now - 86_400_000))) > perDay;
}

/** Blanks message text: used for anything received before consent. */
export async function scrubMessages(phone: string) {
  await db().update(messages).set({ rawText: null, transcript: null }).where(and(eq(messages.phone, phone), eq(messages.direction, "inbound")));
}

export async function escalate(phone: string, reason: string) {
  await db().insert(schema.escalations).values({ phone, kind: "human", reason: reason.slice(0, 1000) });
  return { ok: true as const, note: await msg("escalated") };
}

/**
 * STOP/delete. Removes answers, media, messages and upcoming appointments. The lead row is kept under a random
 * tombstone id (ON UPDATE CASCADE) so the audit trail and past appointment counts stay consistent while nothing
 * links them to this person. Safe to retry: every stage tolerates its work being already done.
 */
export async function eraseUser(phone: string, actor = "user") {
  const d = db();
  const [user] = await d.select().from(users).where(eq(users.phone, phone));
  if (!user) return;

  const storage = getStorage();
  const media = await d.select({ key: messages.mediaKey }).from(messages)
    .where(and(eq(messages.phone, phone), eq(messages.direction, "inbound"), isNotNull(messages.mediaKey)));
  for (const key of new Set(media.map((m) => m.key!))) await storage.delete(key);

  await eraseFromChannel(phone);

  const tombstone = `deleted:${randomUUID()}`;
  await d.transaction(async (tx) => {
    await tx.delete(schema.messages).where(eq(messages.phone, phone));
    await tx.delete(schema.profileAnswers).where(eq(schema.profileAnswers.phone, phone));
    await tx.delete(schema.notificationTokens).where(eq(schema.notificationTokens.phone, phone));
    await tx.update(schema.appointments).set({ status: "cancelled", cancelledBy: "system", notes: null, updatedAt: new Date() })
      .where(and(eq(schema.appointments.phone, phone), eq(schema.appointments.status, "booked")));
    await tx.update(schema.appointments).set({ notes: null }).where(eq(schema.appointments.phone, phone));
    await tx.update(schema.escalations).set({ reason: "[erased]" }).where(eq(schema.escalations.phone, phone));
    await tx.update(schema.auditLog).set({ entityId: tombstone }).where(eq(schema.auditLog.entityId, phone));
    await tx.update(users).set({
      phone: tombstone, name: null, email: null, contactPhone: null, contactPhoneSource: null, status: "deleted", consentAt: null,
      profileComplete: false, profileCompletedAt: null, lastInboundAt: null, offeredSlots: null, qualifiedAt: null, updatedAt: new Date(),
    }).where(eq(users.phone, phone));
  });
  await audit(actor, "user.erased", "user", tombstone);
}

/** Sent straight through the channel: nothing about this lead may be written back to the database. */
export async function sendStopConfirmation(phone: string) {
  await getChannel().sendText(phone, await msg("stop_confirmed"));
}
