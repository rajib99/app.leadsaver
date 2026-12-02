import { and, desc, eq } from "drizzle-orm";
import { getEmbedder, getTranscriber } from "@/lib/ai";
import { bookAppointment, offerSlots, pickOffered, upcomingAppointment } from "@/lib/booking";
import { getChannel, MediaTooLargeError } from "@/lib/channel";
import { isConfigError } from "@/lib/env";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { eraseUser, isGreeting, isRateLimited, isStopCommand, parseYesNo, scrubMessages, sendStopConfirmation } from "@/lib/safety";
import { getNextQuestion } from "@/lib/profile";
import { getSetting, msg } from "@/lib/settings";
import { getStorage } from "@/lib/storage";
import { parsePhone } from "@/lib/text";
import { closingStep, contactQuestion, pendingContactStep } from "./contact";
import { interpretGateReply } from "./interpret";
import { askForNotifications } from "./notify";
import { sendToUser } from "./outbound";

const { users, messages } = schema;

export type NextAction = "agent" | "voice" | "attachment" | "done";

export async function markProcessed(messageId: string) {
  await db().update(messages).set({ processedAt: new Date() }).where(eq(messages.id, messageId));
}

export const messageText = (m: { rawText: string | null; transcript: string | null }) => m.transcript ?? m.rawText ?? "";

/** Deterministic gate before any AI work: STOP, blocks, rate limits, consent, the contact step and slot picks. */
export async function preflight(messageId: string): Promise<NextAction> {
  const d = db();
  const [m] = await d.select().from(messages).where(eq(messages.id, messageId));
  if (!m || m.processedAt) return "done";
  const [user] = await d.select().from(users).where(eq(users.phone, m.phone));
  if (!user) return "done";
  const phone = m.phone;
  const text = m.type === "text" ? (m.rawText ?? "") : "";
  const gateKey = `gate-${messageId}`;
  const done = async (): Promise<NextAction> => { await markProcessed(messageId); return "done"; };

  if (text && isStopCommand(text)) {
    await eraseUser(phone);
    await sendStopConfirmation(phone);
    return "done"; // the message row itself is gone
  }
  if (user.blocked) return done();
  // Left unprocessed on purpose: resuming the bot answers it. Pre-consent text is scrubbed when that happens.
  if (await getSetting<boolean>("bot_paused")) return "done";

  if (text === "__STOP_INFO__") {
    await sendToUser(phone, await msg("stop_info"), { dedupeKey: gateKey, deferOnFailure: true });
    return done();
  }

  // A person from the Page inbox has this conversation. When their time is up, the assistant says it is back (disclosure rule).
  if (user.humanUntil) {
    if (user.humanUntil.getTime() > Date.now()) return done();
    await d.update(users).set({ humanUntil: null }).where(eq(users.phone, phone));
    await sendToUser(phone, await msg("bot_resumed"), { dedupeKey: `botback-${messageId}`, deferOnFailure: true });
  }

  if (await isRateLimited(phone)) {
    const bucket = Math.floor(Date.now() / 60_000);
    await sendToUser(phone, await msg("rate_limited"), { dedupeKey: `ratelimit-${phone}-${bucket}` });
    return done();
  }

  if (user.status !== "active") {
    // Nothing the lead sends is kept until they have agreed to the privacy terms.
    if (!user.consentAt) await scrubMessages(phone);
    if (user.status !== "awaiting_consent") {
      await d.update(users).set({ status: "awaiting_consent" }).where(eq(users.phone, phone));
      await sendToUser(phone, await msg("welcome_consent"), { dedupeKey: gateKey, deferOnFailure: true });
      return done();
    }
    if (!text) {
      await sendToUser(phone, await msg("voice_before_consent"), { dedupeKey: gateKey, deferOnFailure: true });
      return done();
    }
    let answer = parseYesNo(text);
    if (answer === "unclear") answer = await interpretGateReply("consent", await msg("welcome_consent"), text);
    if (answer === "unclear") {
      await sendToUser(phone, await msg("consent_retry"), { dedupeKey: gateKey, deferOnFailure: true });
      return done();
    }
    if (answer === "no") {
      await d.update(users).set({ status: "consent_declined" }).where(eq(users.phone, phone));
      await sendToUser(phone, await msg("consent_declined"), { dedupeKey: gateKey, deferOnFailure: true });
      return done();
    }
    // The system asks the first question, the agent the rest. The contact number and booking come last.
    await d.update(users).set({ status: "active", consentAt: new Date() }).where(eq(users.phone, phone));
    const first = await getNextQuestion(phone);
    const start = await msg("profile_start");
    await sendToUser(phone, first ? `${start} ${first.text}` : start, { dedupeKey: gateKey, deferOnFailure: true });
    return done();
  }

  // A greeting after a break: pick up exactly where they left off, without asking whether to continue.
  if (m.type === "text" && isGreeting(text)) {
    const resume = await resumePrompt(user);
    if (resume) {
      await sendToUser(phone, `${await msg("welcome_back")}\n\n${resume.text}`, { dedupeKey: gateKey, deferOnFailure: true, requestPhone: resume.requestPhone });
      return done();
    }
  }

  if (pendingContactStep(user) === "number" && m.type === "text") {
    const handled = await contactStepReply(m, gateKey);
    if (handled) return done();
  }

  if (m.type === "text" && user.offeredSlots && (await justOfferedSlots(phone))) {
    const start = pickOffered(text, user.offeredSlots.starts);
    if (start) {
      await pickSlot(phone, user.offeredSlots.type, start, gateKey);
      return done();
    }
  }

  if (m.type === "voice") return "voice";
  if (m.type === "image" || m.type === "document") return "attachment";
  if (m.type === "text" && text.trim()) return "agent";
  await sendToUser(phone, await msg("unsupported_type"), { dedupeKey: gateKey, deferOnFailure: true });
  return done();
}

/**
 * The latest text we sent was a numbered list of times, so a bare "2" means the second of them. An opt-in card for
 * later alerts may follow the list; it is not a message the lead answers.
 */
async function justOfferedSlots(phone: string): Promise<boolean> {
  const [last] = await db().select({ rawText: messages.rawText }).from(messages)
    .where(and(eq(messages.phone, phone), eq(messages.direction, "outbound"), eq(messages.type, "text")))
    .orderBy(desc(messages.createdAt)).limit(1);
  return !!last && /(^|\n)\s*1\.\s/.test(last.rawText ?? "");
}

/** Books a time picked from the numbered list; if someone else just took it, lists fresh times. */
async function pickSlot(phone: string, type: string, start: string, gateKey: string) {
  const res = await bookAppointment(phone, type, start, { reschedule: !!(await upcomingAppointment(phone)) });
  if (res.ok) {
    await sendToUser(phone, res.note, { dedupeKey: gateKey, deferOnFailure: true });
    await askForNotifications(phone);
    return;
  }
  const again = await offerSlots(phone, { type, key: "booking_slot_taken" });
  await sendToUser(phone, again.text, { dedupeKey: gateKey, deferOnFailure: true });
}

/** What this lead still owes us, most important first: the next question, then the phone number. Null when nothing is waiting. */
export async function resumePrompt(user: typeof users.$inferSelect): Promise<{ text: string; requestPhone: boolean } | null> {
  if (!user.profileComplete) {
    const next = await getNextQuestion(user.phone);
    if (next) return { text: next.text, requestPhone: false };
  }
  if (pendingContactStep(user)) return { text: await contactQuestion(), requestPhone: true };
  return null;
}

const extFor = (mime: string) =>
  mime.includes("mpeg") ? "mp3" : mime.includes("mp4") ? "m4a" : mime.includes("wav") ? "wav" : mime.startsWith("audio/") ? "ogg" : "bin";

/** Downloads a voice note from the channel and stores it privately. Returns false when the file was refused. */
export async function storeMedia(messageId: string): Promise<boolean> {
  const d = db();
  const [m] = await d.select().from(messages).where(eq(messages.id, messageId));
  if (!m?.mediaId) return false;
  if (m.mediaKey) return true;
  try {
    const file = await getChannel().downloadMedia(m.mediaId, await getSetting<number>("max_media_bytes"));
    const key = `voice/${m.phone.replace(/[^\w]/g, "")}/${m.id}.${extFor(file.mime)}`;
    await getStorage().put(key, file.bytes, file.mime);
    await d.update(messages).set({ mediaKey: key, mediaMime: file.mime }).where(eq(messages.id, messageId));
    return true;
  } catch (err) {
    if (!(err instanceof MediaTooLargeError)) {
      logger.error({ err, messageId }, "media could not be stored");
      throw err;
    }
    await sendToUser(m.phone, await msg("file_too_large"), { dedupeKey: `toolarge-${messageId}` });
    await markProcessed(messageId);
    return false;
  }
}

/** Errors that a retry cannot fix: missing settings, or a download the channel refused. Retrying them only delays the reply. */
export const isPermanentMediaError = (err: unknown) => isConfigError(err) || (err instanceof Error && err.name === "PermanentMediaError");

/** Returns true when there is usable text to continue with. */
export async function transcribeMessage(messageId: string): Promise<boolean> {
  const d = db();
  const [m] = await d.select().from(messages).where(eq(messages.id, messageId));
  if (!m?.mediaKey) return false;
  if (m.transcript) return true;
  const file = await getStorage().get(m.mediaKey);
  const result = await getTranscriber().transcribe(file.bytes, file.mime);
  logger.info({ messageId, seconds: result.seconds }, "voice note transcribed");
  const minChars = await getSetting<number>("min_transcript_chars");
  const usable = result.text.trim().length >= minChars;
  await d.update(messages).set({ transcript: usable ? result.text.trim() : null, usageSeconds: result.seconds }).where(eq(messages.id, messageId));
  return usable;
}

export async function askToRetype(messageId: string) {
  const [m] = await db().select().from(messages).where(eq(messages.id, messageId));
  if (!m) return;
  await sendToUser(m.phone, await msg("voice_unclear"), { dedupeKey: `voiceretry-${messageId}` });
  await markProcessed(messageId);
}

/** Photos and files are not read or downloaded: answers come from the conversation. */
export async function attachmentNotRead(messageId: string) {
  const [m] = await db().select().from(messages).where(eq(messages.id, messageId));
  if (!m) return;
  await sendToUser(m.phone, await msg("attachment_not_read"), { dedupeKey: `attachment-${messageId}` });
  await markProcessed(messageId);
}

export async function embedMessage(messageId: string) {
  const d = db();
  const [m] = await d.select().from(messages).where(eq(messages.id, messageId));
  if (!m) return false;
  const text = messageText(m);
  if (!text.trim()) return false;
  const embedding = await getEmbedder().embed(text, "passage");
  await d.insert(schema.messageEmbeddings).values({ messageId, phone: m.phone, embedding }).onConflictDoNothing();
  return true;
}

/** Accepts a typed number, alone or inside a sentence. Returns E.164 or null. */
export async function parseTypedPhone(text: string): Promise<string | null> {
  return parsePhone(text, await getSetting<string>("default_country_code"));
}

const hasManyDigits = (text: string) => (text.match(/\d/g) ?? []).length >= 6;

/**
 * The contact step, after every question (Messenger, where we have no number yet): a number shared through the
 * channel's own control, or typed. Then the closing step: thanks, and the booking offer. Returns false when the
 * message is something else (a question, say): the agent answers it and reminds them.
 */
async function contactStepReply(m: typeof messages.$inferSelect, gateKey: string): Promise<boolean> {
  const phone = m.phone;
  const text = m.rawText ?? "";
  const shared = m.sharedPhone;
  const typed = shared ? null : await parseTypedPhone(text);
  if (!shared && !typed) {
    if (!hasManyDigits(text)) return false;
    await sendToUser(phone, await msg("phone_retry"), { dedupeKey: gateKey, deferOnFailure: true, requestPhone: true });
    return true;
  }
  await db().update(users).set({
    contactPhone: (shared ?? typed)!, contactPhoneSource: shared ? "messenger_profile" : "typed", updatedAt: new Date(),
  }).where(eq(users.phone, phone));
  const closing = await closingStep(phone);
  await sendToUser(phone, closing ?? (await msg("qualification_done")), { dedupeKey: gateKey, deferOnFailure: true });
  await askForNotifications(phone);
  return true;
}
