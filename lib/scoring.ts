import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { conditionMet } from "@/lib/profile";
import { getSetting } from "@/lib/settings";
import type { ScoringRule } from "@/lib/settings-defaults";

export type LeadTier = "hot" | "warm" | "cold";
export type Tiers = { hot: number; warm: number };
export type ScoreLine = { key: string; earned: number; max: number };

type QuestionLike = { key: string; active: boolean; askCondition: unknown };

function ruleMax(rule: ScoringRule): number {
  if (rule.type === "answered") return rule.points;
  if (rule.type === "map") return Math.max(0, ...Object.values(rule.points));
  return Math.max(0, ...rule.ranges.map((r) => r.points));
}

function ruleEarned(rule: ScoringRule, value: unknown): number {
  if (value == null) return 0;
  if (rule.type === "answered") return value === "declined" || value === "" ? 0 : rule.points;
  if (rule.type === "map") return rule.points[String(value)] ?? 0;
  const n = Number(value);
  return rule.ranges.find((r) => n >= r.min && n <= r.max)?.points ?? 0;
}

/**
 * Deterministic lead score, 0-100: points earned over the points available to this lead. A rule counts only when its
 * question is active and applies to them (a renter is never scored on mortgage financing). Unanswered questions that
 * apply still count towards the maximum, so a half-finished lead scores lower than the same lead completed.
 */
export function computeLeadScore(rules: ScoringRule[], questions: QuestionLike[], values: Record<string, unknown>) {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const lines: ScoreLine[] = [];
  for (const rule of rules) {
    const q = byKey.get(rule.key);
    if (!q?.active || !conditionMet(q.askCondition, values)) continue;
    lines.push({ key: rule.key, earned: ruleEarned(rule, values[rule.key]), max: ruleMax(rule) });
  }
  const max = lines.reduce((s, l) => s + l.max, 0);
  const earned = lines.reduce((s, l) => s + l.earned, 0);
  return { score: max ? Math.round((100 * earned) / max) : 0, lines };
}

export function tierFor(score: number, tiers: Tiers): LeadTier {
  return score >= tiers.hot ? "hot" : score >= tiers.warm ? "warm" : "cold";
}

/** Recomputes and stores a lead's score and tier from their current answers. */
export async function rescoreLead(phone: string) {
  const d = db();
  const [rules, tiers, questions, answers] = await Promise.all([
    getSetting<ScoringRule[]>("lead_scoring"), getSetting<Tiers>("lead_tiers"),
    d.select().from(schema.questions).orderBy(asc(schema.questions.order)),
    d.select().from(schema.profileAnswers).where(eq(schema.profileAnswers.phone, phone)),
  ]);
  const values = Object.fromEntries(answers.map((a) => [a.questionKey, a.value]));
  const { score } = computeLeadScore(rules, questions, values);
  const tier = tierFor(score, tiers);
  await d.update(schema.users).set({ leadScore: score, leadTier: tier, updatedAt: new Date() }).where(eq(schema.users.phone, phone));
  return { score, tier };
}

/** Rescores everyone after the rules change in the admin panel. */
export async function rescoreAll() {
  const rows = await db().select({ phone: schema.users.phone }).from(schema.users).where(eq(schema.users.status, "active"));
  for (const r of rows) await rescoreLead(r.phone);
  return rows.length;
}
