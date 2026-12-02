import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAiForTests } from "@/lib/ai";
import { MockLLMProvider } from "@/lib/ai/mock-llm";
import { audit } from "@/lib/audit";
import { mockMediaKey, MockChannelAdapter } from "@/lib/channel/mock";
import { ingestPayload } from "@/lib/conversation/ingest";
import { inServiceWindow, sendToUser } from "@/lib/conversation/outbound";
import { attachmentNotRead, preflight, storeMedia, transcribeMessage } from "@/lib/conversation/pipeline";
import { db, schema } from "@/lib/db";
import { eraseUser, guardReply, isGreeting, isStopCommand, limitQuestions, parseYesNo } from "@/lib/safety";
import { setSetting } from "@/lib/settings";
import { getStorage } from "@/lib/storage";
import { parseEmail, parsePhone } from "@/lib/text";
import { inbound, makeUser, outbound, sentEvents } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); setAiForTests({ llm: new MockLLMProvider() }); });

const P = "+15550100501";
const payloadMsg = (id: string, text: string, phone = P) => ({
  messages: [{ waMessageId: id, phone, type: "text" as const, text, timestamp: new Date() }], statuses: [],
});
const user = async (phone = P) => (await db().select().from(schema.users).where(eq(schema.users.phone, phone)))[0];
const step = async (text: string, phone = P) => { const m = await inbound(phone, text); return { action: await preflight(m.id), id: m.id }; };

describe("ingest", () => {
  it("dedupes redelivery: one row, event re-sent with the same id only until processed", async () => {
    await ingestPayload(payloadMsg("w1", "hi"));
    await ingestPayload(payloadMsg("w1", "hi"));
    expect(await db().select().from(schema.messages)).toHaveLength(1);
    const ev = sentEvents().filter((e) => e.name === "wa/message.received");
    expect(new Set(ev.map((e) => e.id))).toEqual(new Set(["wa-w1"]));
    await db().update(schema.messages).set({ processedAt: new Date() });
    const before = sentEvents().length;
    await ingestPayload(payloadMsg("w1", "hi"));
    expect(sentEvents().length).toBe(before);
  });
  it("a phone-number channel gives the lead's contact number up front", async () => {
    await ingestPayload(payloadMsg("w2", "hi"));
    expect(await user()).toMatchObject({ contactPhone: P, contactPhoneSource: "channel" });
    expect(inServiceWindow((await user())!.lastInboundAt)).toBe(true);
    expect(inServiceWindow(new Date(Date.now() - 25 * 3600 * 1000))).toBe(false);
    expect(inServiceWindow(null)).toBe(false);
  });
  it("stores delivery and read statuses and never moves them backwards", async () => {
    await makeUser(P);
    await db().insert(schema.messages).values({ phone: P, direction: "outbound", type: "text", rawText: "x", waMessageId: "out1", status: "sent" });
    const st = (status: "delivered" | "read" | "failed") => ({ messages: [], statuses: [{ waMessageId: "out1", status, timestamp: new Date() }] });
    await ingestPayload(st("read"));
    await ingestPayload(st("delivered"));
    const [m] = await db().select().from(schema.messages).where(eq(schema.messages.waMessageId, "out1"));
    expect(m!.status).toBe("read");
  });
});

describe("24-hour window on outbound", () => {
  it("skips free text outside the window when no template is set, and uses one when it is", async () => {
    await makeUser(P, {}, { lastInboundAt: new Date(Date.now() - 48 * 3600 * 1000) });
    expect(await sendToUser(P, "Reminder", { dedupeKey: "a", template: "appointment_reminder" })).toBe("skipped_window");
    await setSetting("templates", { appointment_reminder: "ls_reminder" });
    expect(await sendToUser(P, "Reminder", { dedupeKey: "b", template: "appointment_reminder" })).toBe("sent");
    const rows = await db().select().from(schema.messages).orderBy(schema.messages.createdAt);
    expect(rows.map((r) => [r.type, r.status])).toEqual([["text", "skipped_window"], ["template", "sent"]]);
  });
  it("dedupe key delivers once across retries", async () => {
    await makeUser(P);
    expect(await sendToUser(P, "x", { dedupeKey: "k" })).toBe("sent");
    expect(await sendToUser(P, "x", { dedupeKey: "k" })).toBe("duplicate");
    expect(await outbound(P)).toHaveLength(1);
  });
});

describe("parsers", () => {
  it("yes and no, loosely", () => {
    for (const y of ["yes", "Yesss!", "yeah sure", "ok", "OK!", "sure", "fine", "I agree", "go ahead", "no problem", "👍"]) expect(parseYesNo(y), y).toBe("yes");
    for (const n of ["no", "Nope", "nah", "no thanks", "I don't agree"]) expect(parseYesNo(n), n).toBe("no");
    for (const u of ["maybe later", "what is this?", "hello"]) expect(parseYesNo(u), u).toBe("unclear");
  });
  it("only a bare greeting counts as one", () => {
    for (const g of ["hi", "Hello there", "hey!", "good morning", "👋", "are you there?"]) expect(isGreeting(g), g).toBe(true);
    for (const t of ["hi, I want to sell my flat", "hello can I book a viewing"]) expect(isGreeting(t), t).toBe(false);
  });
  it("only an exact STOP command erases", () => {
    for (const s of ["STOP", "stop.", "Unsubscribe", "delete my data"]) expect(isStopCommand(s), s).toBe(true);
    for (const s of ["please don't stop", "stop by the house on Friday"]) expect(isStopCommand(s), s).toBe(false);
  });
  it("phone numbers and emails", () => {
    expect(parsePhone("(555) 123-4567", "+1")).toBe("+15551234567");
    expect(parsePhone("my cell is 555.123.4567 thanks", "+1")).toBe("+15551234567");
    expect(parsePhone("1 555 123 4567", "+1")).toBe("+15551234567");
    expect(parsePhone("+44 7700 900123", "+1")).toBe("+447700900123");
    expect(parsePhone("07700 900123", "+44")).toBe("+447700900123");
    expect(parsePhone("0044 7700 900123", "+1")).toBe("+447700900123");
    expect(parsePhone("call me at 3pm", "+1")).toBeNull();
    expect(parsePhone("123 456", "+1")).toBeNull();
    expect(parseEmail("sure, it's Jamie.Lee@Example.com.")).toBe("jamie.lee@example.com");
    expect(parseEmail("no email")).toBeNull();
  });
});

describe("consent", () => {
  it("walks new → consent → active, keeping no pre-consent text, then asks the first question", async () => {
    expect((await step("hi, I'm Sam, my number is 555 1234")).action).toBe("done");
    expect((await user())!.status).toBe("awaiting_consent");
    const welcome = (await outbound(P))[0]!;
    expect(welcome).toContain("Acme Realty");
    expect(welcome).toContain("Ava");
    expect(welcome).toContain("STOP");
    expect(welcome).toContain("/privacy");
    expect((await db().select().from(schema.messages).where(eq(schema.messages.direction, "inbound")))[0]!.rawText).toBeNull();
    await step("yes");
    expect((await user())!.status).toBe("active");
    expect((await outbound(P)).at(-1)).toBe("Thanks! Let's get started. First, what's your name?");
  });
  it("loose answers go to the interpreter instead of being re-asked", async () => {
    const seen: string[] = [];
    setAiForTests({ llm: { chat: async ({ messages }) => {
      seen.push(String(messages[1]!.content));
      return { content: "yes", toolCalls: [], usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } };
    } } });
    await step("hello");
    await step("go for it, happy with that");
    expect((await user())!.status).toBe("active");
    expect(seen.map((c) => JSON.parse(c).kind)).toEqual(["consent"]);
  });
  it("an interpreter that cannot tell re-asks rather than guessing", async () => {
    await step("hello");
    await step("what do you do with it?"); // the mock LLM answers "unclear"
    expect((await user())!.status).toBe("awaiting_consent");
    expect((await outbound(P)).at(-1)).toContain("didn't catch that");
  });
  it("declining consent stores nothing and can restart later", async () => {
    await step("hello");
    await step("no");
    expect((await user())!.status).toBe("consent_declined");
    expect((await outbound(P)).at(-1)).toContain("haven't kept");
    await step("hi again");
    expect((await user())!.status).toBe("awaiting_consent");
  });
  it("voice before consent is not downloaded", async () => {
    await step("hello");
    const m = await inbound(P, "", "voice", { mediaId: "m-x", rawText: null });
    expect(await preflight(m.id)).toBe("done");
    expect((await outbound(P)).at(-1)).toContain("reply in text");
  });
});

describe("sends that fail mid-step", () => {
  it("the consent gate keeps its message queued and is not re-judged by a retry", async () => {
    vi.spyOn(MockChannelAdapter.prototype, "sendText").mockRejectedValueOnce(new Error("down"));
    const first = await step("hello");
    expect(first.action).toBe("done");
    const [row] = await db().select().from(schema.messages).where(eq(schema.messages.dedupeKey, `gate-${first.id}`));
    expect(row!.status).toBe("queued");
    expect(await preflight(first.id)).toBe("done"); // already processed
  });
});

describe("rate limit", () => {
  it("over the limit gets one notice and no agent run", async () => {
    await makeUser(P);
    await setSetting("rate_limit_per_minute", 2);
    for (let i = 0; i < 3; i++) await inbound(P, `message ${i}`);
    const { action } = await step("one more");
    expect(action).toBe("done");
    await step("and another");
    expect((await outbound(P)).filter((t) => t.includes("very quickly"))).toHaveLength(1);
  });
});

describe("media", () => {
  const SAMPLE = new Uint8Array([9, 9, 9]);
  const voice = async (bytes = SAMPLE) => {
    await getStorage().put(mockMediaKey("media1"), bytes, "audio/ogg");
    return inbound(P, "", "voice", { mediaId: "media1", rawText: null });
  };
  it("rejects files over the limit politely", async () => {
    await makeUser(P);
    await setSetting("max_media_bytes", 2);
    const m = await voice();
    expect(await storeMedia(m.id)).toBe(false);
    expect((await outbound(P))[0]).toContain("16 MB");
    expect((await db().select().from(schema.messages).where(eq(schema.messages.id, m.id)))[0]!.mediaKey).toBeNull();
  });
  it("stores voice privately, and an unintelligible transcript asks to retype", async () => {
    await makeUser(P);
    const m = await voice();
    expect(await storeMedia(m.id)).toBe(true);
    const [row] = await db().select().from(schema.messages).where(eq(schema.messages.id, m.id));
    expect(row!.mediaKey).toMatch(/^voice\//);
    expect((await getStorage().get(row!.mediaKey!)).mime).toBe("audio/ogg");
    expect(await transcribeMessage(m.id)).toBe(false); // not in the manifest → empty text
  });
  it("uses the sample transcript and logs usage seconds", async () => {
    await makeUser(P);
    const m = await voice(new Uint8Array(readFileSync("samples/voice/01.ogg")));
    await storeMedia(m.id);
    expect(await transcribeMessage(m.id)).toBe(true);
    const [row] = await db().select().from(schema.messages).where(eq(schema.messages.id, m.id));
    expect(row!.transcript).toContain("three bedroom house");
    expect(row!.usageSeconds).toBeGreaterThan(0);
  });
  it("photos and files are not downloaded: the lead is asked to type instead", async () => {
    await makeUser(P);
    const m = await inbound(P, "", "image", { mediaId: "img1", rawText: null });
    expect(await preflight(m.id)).toBe("attachment");
    await attachmentNotRead(m.id);
    expect((await outbound(P)).at(-1)).toContain("can't open photos or files");
    expect((await db().select().from(schema.messages).where(eq(schema.messages.id, m.id)))[0]!.mediaKey).toBeNull();
  });
});

describe("STOP", () => {
  it("erases answers, messages, media and the upcoming appointment, and keeps no link to the number", async () => {
    await makeUser(P);
    await getStorage().put("voice/x/1.ogg", new Uint8Array([1]), "audio/ogg");
    await db().insert(schema.messages).values({ phone: P, direction: "inbound", type: "voice", mediaKey: "voice/x/1.ogg" });
    const start = new Date(Date.now() + 86400_000);
    await db().insert(schema.appointments).values({ phone: P, type: "consultation", startsAt: start, endsAt: new Date(start.getTime() + 1800_000), notes: "gate code 1234" });
    await db().insert(schema.escalations).values({ phone: P, kind: "human", reason: "call me at 555 0100" });
    await audit("admin@x", "user.blocked", "user", P);

    const { action } = await step("STOP");
    expect(action).toBe("done");
    expect(await user()).toBeUndefined();
    const [tomb] = await db().select().from(schema.users);
    expect(tomb).toMatchObject({ status: "deleted", name: null, email: null, contactPhone: null });
    expect(tomb!.phone).toMatch(/^deleted:/);
    expect(await db().select().from(schema.messages)).toHaveLength(0);
    expect(await db().select().from(schema.profileAnswers)).toHaveLength(0);
    const [appt] = await db().select().from(schema.appointments);
    expect(appt).toMatchObject({ status: "cancelled", cancelledBy: "system", notes: null, phone: tomb!.phone });
    expect((await db().select().from(schema.escalations))[0]!.reason).toBe("[erased]");
    expect(JSON.stringify(await db().select().from(schema.auditLog))).not.toContain(P);
    await expect(getStorage().get("voice/x/1.ogg")).rejects.toThrow();
  });
  it("a returning person starts fresh", async () => {
    await makeUser(P);
    await eraseUser(P);
    await step("hello");
    expect((await user())!.status).toBe("awaiting_consent");
  });
});

describe("guardReply", () => {
  it("hides any number but the lead's own, in any common format", () => {
    expect(guardReply("Call 555-987-6543 or (555) 987 6543 or +44 7700 900123", [])).toBe("Call [hidden] or [hidden] or [hidden]");
    expect(guardReply("We'll call you on +1 555 123 4567", ["+15551234567"])).toBe("We'll call you on +1 555 123 4567");
  });
  it("keeps at most two questions, but never cuts a numbered list of times", () => {
    expect(limitQuestions("A? B? C?")).toBe("A? B?");
    expect(limitQuestions("Want to book? Which suits you?\n1. Monday\n2. Tuesday")).toBe("Want to book? Which suits you?\n1. Monday\n2. Tuesday");
  });
});
