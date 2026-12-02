import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { conditionMet, getNextQuestion, isProfileComplete, loadAnswers, loadQuestions, pendingQuestions, saveAnswer, validateAnswer } from "@/lib/profile";

const P = "+15550100301";
const active = () => db().insert(schema.users).values({ phone: P, status: "active", consentAt: new Date() });
const save = (questionKey: string, value: unknown, confidence = 0.95) => saveAnswer({ phone: P, questionKey, value, source: "asked", confidence });

describe("validation", () => {
  const q = (fieldType: string, options: unknown = null) => ({ key: "k", fieldType, options });
  it("normalizes each field type", () => {
    expect(validateAnswer(q("select", [{ value: "buy", label: "Buy" }]), "Buy")).toEqual({ ok: true, value: "buy" });
    expect(validateAnswer(q("select", [{ value: "buy", label: "Buy" }]), "lease").ok).toBe(false);
    expect(validateAnswer(q("number", { min: 0, max: 20 }), "3 beds")).toEqual({ ok: true, value: 3 });
    expect(validateAnswer(q("number", { min: 0, max: 20 }), "25").ok).toBe(false);
    expect(validateAnswer(q("number"), "$450k")).toEqual({ ok: true, value: 450000 });
    expect(validateAnswer(q("number"), "1.2m")).toEqual({ ok: true, value: 1200000 });
    expect(validateAnswer(q("range"), "between 400 and 300")).toEqual({ ok: true, value: { min: 300, max: 400 } });
    expect(validateAnswer(q("email"), "It's Sam@Example.com")).toEqual({ ok: true, value: "sam@example.com" });
    expect(validateAnswer(q("email"), "declined")).toEqual({ ok: true, value: "declined" });
    expect(validateAnswer(q("email"), "not telling").ok).toBe(false);
    expect(validateAnswer(q("text"), "  near the park ")).toEqual({ ok: true, value: "near the park" });
    expect(validateAnswer(q("text"), " ").ok).toBe(false);
  });
});

describe("ask conditions", () => {
  it("supports eq, neq, in, exists, all and any", () => {
    const a = { intent: "rent", property_type: "condo" };
    expect(conditionMet({ field: "intent", op: "eq", value: "rent" }, a)).toBe(true);
    expect(conditionMet({ field: "intent", op: "neq", value: "sell" }, a)).toBe(true);
    expect(conditionMet({ field: "timeline", op: "neq", value: "asap" }, a)).toBe(false); // unanswered: not yet
    expect(conditionMet({ field: "intent", op: "in", value: ["buy", "invest"] }, a)).toBe(false);
    expect(conditionMet({ field: "property_type", op: "exists" }, a)).toBe(true);
    expect(conditionMet({ all: [{ field: "intent", value: "rent" }, { field: "property_type", value: "condo" }] }, a)).toBe(true);
    expect(conditionMet({ any: [{ field: "intent", value: "buy" }, { field: "property_type", value: "condo" }] }, a)).toBe(true);
    expect(conditionMet(null, a)).toBe(true);
  });
});

describe("question engine", () => {
  it("asks in order and branches on intent", async () => {
    await active();
    expect((await getNextQuestion(P))!.key).toBe("name");
    await save("name", "Sam");
    await save("intent", "Rent");
    await save("property_type", "apartment");
    expect((await getNextQuestion(P))!.key).toBe("location");
    const keys = pendingQuestions(await loadQuestions(), await loadAnswers(P)).map((q) => q.key);
    expect(keys).toContain("rent_budget");
    expect(keys).not.toContain("budget");
    expect(keys).not.toContain("financing");
    expect(keys).not.toContain("property_address");
  });
  it("sellers are asked where the property is, and nothing about budget or bedrooms", async () => {
    await active();
    for (const [k, v] of [["name", "Pat"], ["intent", "sell"], ["property_type", "house"]] as const) await save(k, v);
    const keys = pendingQuestions(await loadQuestions(), await loadAnswers(P)).map((q) => q.key);
    expect(keys[0]).toBe("property_address");
    for (const k of ["location", "budget", "rent_budget", "bedrooms", "financing", "sell_first"]) expect(keys).not.toContain(k);
  });
  it("completes when every required applicable question is answered, mirrors name and email, and skips optional ones", async () => {
    await active();
    const answers: [string, unknown][] = [
      ["name", "Sam"], ["intent", "rent"], ["property_type", "condo"], ["location", "Midtown"], ["rent_budget", "1500_2500"],
      ["bedrooms", 2], ["timeline", "1_3_months"], ["other_agent", "no"], ["email", "sam@example.com"],
    ];
    for (const [k, v] of answers) expect((await save(k, v)).ok).toBe(true);
    expect(isProfileComplete(await loadQuestions(), await loadAnswers(P))).toBe(false);
    const last = await save("notes", "Pet friendly please");
    expect(last).toMatchObject({ ok: true, profileCompleted: true, profileComplete: true });
    const [u] = await db().select().from(schema.users).where(eq(schema.users.phone, P));
    expect(u).toMatchObject({ name: "Sam", email: "sam@example.com", profileComplete: true });
    expect(u!.leadScore).toBeGreaterThan(0);
  });
  it("a low-confidence answer is asked once to confirm, then counts", async () => {
    await active();
    await save("name", "Sam");
    await save("intent", "buy", 0.6);
    expect((await getNextQuestion(P))!.key).toBe("intent");
    await db().update(schema.profileAnswers).set({ confirmAskedAt: new Date() });
    expect((await getNextQuestion(P))!.key).toBe("property_type");
  });
  it("an inference never overwrites a stated answer; unknown keys are refused", async () => {
    await active();
    await save("timeline", "asap");
    const res = await saveAnswer({ phone: P, questionKey: "timeline", value: "just_browsing", source: "inferred", confidence: 0.7 });
    expect(res).toMatchObject({ ok: true, stored: false });
    expect((await loadAnswers(P))[0]!.value).toBe("asap");
    expect((await saveAnswer({ phone: P, questionKey: "is_admin", value: "yes", source: "asked", confidence: 1 })).ok).toBe(false);
  });
});
