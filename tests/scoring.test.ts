import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { QUESTION_SEED } from "@/lib/questions-seed";
import { computeLeadScore, rescoreAll, tierFor } from "@/lib/scoring";
import { setSetting } from "@/lib/settings";
import { DEFAULT_SCORING_RULES } from "@/lib/settings-defaults";
import { BUYER, makeUser } from "./helpers";

const questions = QUESTION_SEED;
const score = (values: Record<string, unknown>) => computeLeadScore(DEFAULT_SCORING_RULES, questions, values).score;

describe("lead score", () => {
  it("a ready, pre-approved buyer with no agent is hot; a browser is cold", () => {
    expect(score(BUYER)).toBeGreaterThanOrEqual(85);
    expect(tierFor(score(BUYER), { hot: 70, warm: 40 })).toBe("hot");
    const browsing = { ...BUYER, timeline: "just_browsing", financing: "not_sure", budget: "under_250k", other_agent: "yes", email: "declined" };
    expect(score(browsing)).toBeLessThan(40);
    expect(tierFor(score(browsing), { hot: 70, warm: 40 })).toBe("cold");
  });
  it("only scores what applies: a seller is not marked down for having no budget or financing", () => {
    const seller = { name: "Pat", intent: "sell", property_type: "house", property_address: "Elm St", timeline: "asap", other_agent: "no", email: "p@x.com", notes: "-" };
    const { score: s, lines } = computeLeadScore(DEFAULT_SCORING_RULES, questions, seller);
    expect(s).toBe(100);
    expect(lines.map((l) => l.key)).not.toContain("financing");
    expect(lines.map((l) => l.key)).not.toContain("budget");
  });
  it("unanswered questions that apply still count against a half-finished lead", () => {
    expect(score({ intent: "buy" })).toBeLessThan(20);
    expect(score({})).toBe(0);
  });
  it("supports answered and range rules, and ignores rules for missing or inactive questions", () => {
    const qs = [{ key: "bedrooms", active: true, askCondition: null }, { key: "email", active: true, askCondition: null }, { key: "old", active: false, askCondition: null }];
    const rules = [
      { key: "bedrooms", type: "range" as const, ranges: [{ min: 0, max: 1, points: 2 }, { min: 2, max: 10, points: 10 }] },
      { key: "email", type: "answered" as const, points: 10 },
      { key: "old", type: "answered" as const, points: 50 },
      { key: "nope", type: "answered" as const, points: 50 },
    ];
    expect(computeLeadScore(rules, qs, { bedrooms: 3, email: "a@b.co" }).score).toBe(100);
    expect(computeLeadScore(rules, qs, { bedrooms: 1, email: "declined" }).score).toBe(10);
  });
  it("saving an answer rescores the lead; changing the rules rescores everyone", async () => {
    const P = "+15550100601";
    await makeUser(P);
    const before = (await db().select().from(schema.users).where(eq(schema.users.phone, P)))[0]!;
    expect(before.leadTier).toBe("hot");
    await setSetting("lead_scoring", [{ key: "timeline", type: "map", points: { asap: 0, just_browsing: 10 } }]);
    await rescoreAll();
    const after = (await db().select().from(schema.users).where(eq(schema.users.phone, P)))[0]!;
    expect(after).toMatchObject({ leadScore: 0, leadTier: "cold" });
  });
});
