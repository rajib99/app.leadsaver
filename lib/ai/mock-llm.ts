import type { AgentContext } from "@/lib/conversation/context";
import type { ChatMessage, LLMProvider, LLMResult, ToolDefinition } from "./types";

/**
 * Deterministic, rule-based stand-in used for development and tests when no LLM key is set.
 * It speaks the real tool protocol, so everything around the LLM is exercised for real.
 * It is NOT a measure of extraction quality.
 */
type Call = { name: string; args: Record<string, unknown> };
type Q = AgentContext["questions"][number];

const amount = (t: string): number | null => {
  const m = t.toLowerCase().replace(/[$,]/g, "").match(/(\d+(?:\.\d+)?)\s*(k|m|million|thousand|grand)?\b/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === "k" || m[2] === "thousand" || m[2] === "grand" ? 1e3 : m[2] ? 1e6 : 1);
};

const bucket = (n: number, edges: [number, string][], top: string) => edges.find(([max]) => n < max)?.[1] ?? top;

const YES = /^(yes|yeah|yep|yup|sure|i am|we are|correct)\b/i;
const NO = /^(no|nope|nah|not yet|not really|i'?m not|we'?re not)\b/i;

function selectValue(q: Q, text: string): string | undefined {
  const t = text.toLowerCase();
  const options = (Array.isArray(q.options) ? q.options : []) as { value: string; label: string }[];
  switch (q.key) {
    case "intent":
      return /\bsell/.test(t) ? "sell" : /\b(rent|lease)/.test(t) ? "rent" : /\binvest/.test(t) ? "invest" : /\b(buy|purchase|own)/.test(t) ? "buy" : undefined;
    case "timeline":
      if (/asap|as soon|immediately|right away|\bnow\b|this month/.test(t)) return "asap";
      if (/brows|not sure|no rush|just looking/.test(t)) return "just_browsing";
      if (/year/.test(t)) return "6_12_months";
      {
        const n = Number(t.match(/\d+/)?.[0] ?? NaN);
        if (Number.isFinite(n)) return n <= 3 ? "1_3_months" : n <= 6 ? "3_6_months" : "6_12_months";
      }
      return undefined;
    case "financing":
      return /cash/.test(t) ? "cash" : /pre-?approv/.test(t) ? "pre_approved" : /mortgage|loan|financ/.test(t) ? "need_mortgage" : /not sure|don'?t know/.test(t) ? "not_sure" : undefined;
    case "budget": {
      const n = amount(t);
      return n == null ? undefined : bucket(n, [[250e3, "under_250k"], [500e3, "250k_500k"], [1e6, "500k_1m"], [2e6, "1m_2m"]], "over_2m");
    }
    case "rent_budget": {
      const n = amount(t);
      return n == null ? undefined : bucket(n, [[1500, "under_1500"], [2500, "1500_2500"], [4000, "2500_4000"]], "over_4000");
    }
  }
  if (options.some((o) => o.value === "yes") && (YES.test(t) || NO.test(t))) return YES.test(t) ? "yes" : "no";
  // Longest label first, so "townhouse" is not read as "house".
  return [...options].sort((x, y) => y.label.length - x.label.length)
    .find((o) => t.includes(o.label.toLowerCase()) || t.includes(o.value.replace(/_/g, " ")))?.value;
}

function parseDirectAnswer(q: Q, text: string): unknown {
  const t = text.trim();
  switch (q.type) {
    case "number": return /studio/i.test(t) ? 0 : t.match(/\d+/)?.[0];
    case "select": return selectValue(q, t);
    case "email": return /\S+@\S+/.test(t) ? t : /^(no|nope|rather not|skip)/i.test(t) ? "declined" : undefined;
    default: return t || undefined;
  }
}

function extractVolunteered(text: string, ctx: AgentContext, skip: string | undefined): Call[] {
  const calls: Call[] = [];
  const save = (key: string, value: unknown) => {
    if (key === skip || ctx.profile[key] || !ctx.questions.some((q) => q.key === key)) return;
    calls.push({ name: "save_answer", args: { question_key: key, value, source: "volunteered", confidence: 0.9 } });
  };
  const name = text.match(/(?:my name is|i'?m called|this is)\s+([A-Z][a-z]+)/);
  if (name) save("name", name[1]);
  const intentQ = ctx.questions.find((q) => q.key === "intent");
  if (intentQ && /\b(looking to|want to|wanting to|hoping to|planning to)\s+(buy|rent|sell|invest)/i.test(text)) save("intent", selectValue(intentQ, text));
  const email = text.match(/[^\s@]+@[^\s@]+\.[a-z]{2,}/i)?.[0];
  if (email) save("email", email);
  const beds = text.match(/(\d+)\s*(?:bed|br\b|bedroom)/i);
  if (beds) save("bedrooms", Number(beds[1]));
  return calls;
}

function firstRound(text: string, ctx: AgentContext, lastAssistant: string): Call[] {
  const t = text.toLowerCase();
  const b = ctx.booking;

  if (b.appointment && /\bcancel\b/.test(t)) return [{ name: "cancel_appointment", args: { appointment_id: b.appointment.appointment_id } }];
  const pick = t.match(/(?:option|slot|number|#)\s*(\d)|^(\d)$/);
  if (b.offered_slots.length && pick && /(^|\n)1\. /.test(lastAssistant)) {
    const slot = b.offered_slots[Number(pick[1] ?? pick[2]) - 1];
    if (slot) return [{ name: "book_appointment", args: { start: slot.start, reschedule: !!b.appointment } }];
  }
  if (b.enabled && /\b(book|schedule|appointment|reschedule|available times|availability|viewing|meet)\b/.test(t)) {
    const tomorrow = /tomorrow/.test(t);
    const part = /morning/.test(t) ? "morning" : /afternoon/.test(t) ? "afternoon" : /evening/.test(t) ? "evening" : undefined;
    return [{ name: "get_available_slots", args: { ...(part ? { part_of_day: part } : {}), ...(tomorrow ? { date: addDays(b.today, 1) } : {}) } }];
  }
  if (/\b(talk|speak|chat)\b.*\b(person|human|agent|someone|real)\b|\bhuman\b/.test(t)) return [{ name: "escalate_to_human", args: { reason: text } }];

  const asked = ctx.questions.find((q) => !q.answered && lastAssistant.includes(q.text));
  const calls: Call[] = [];
  if (asked) {
    const value = parseDirectAnswer(asked, text);
    if (value !== undefined) calls.push({ name: "save_answer", args: { question_key: asked.key, value, source: "asked", confidence: 0.95 } });
  }
  calls.push(...extractVolunteered(text, ctx, asked?.key));
  if (!ctx.profile_complete) calls.push({ name: "get_next_question", args: {} });
  return calls;
}

const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
};

function finalReply(results: { name: string; result: Record<string, unknown> }[]): string {
  const parts: string[] = [];
  for (const { name, result } of results) {
    if (result.ok === false) parts.push(`Sorry, that didn't work: ${String(result.error)}`);
    else if (name === "get_available_slots") {
      const slots = (result.slots ?? []) as { n: number; when: string }[];
      parts.push(slots.length ? `Here are the times I have:\n${slots.map((s) => `${s.n}. ${s.when}`).join("\n")}\nWhich one works for you?` : "I don't have any open times then. Would another day suit you?");
    } else if (typeof result.note === "string") parts.push(result.note);
  }
  const next = results.find((r) => r.name === "get_next_question")?.result as { questions?: { text: string }[]; profile_complete?: boolean } | undefined;
  if (next?.questions?.length) parts.push(`Got it. ${next.questions[0]!.text}`);
  else if (next?.profile_complete) parts.push("Got it.");
  return parts.join(" ") || "Thanks!";
}

export class MockLLMProvider implements LLMProvider {
  async chat({ messages, tools }: { messages: ChatMessage[]; tools: ToolDefinition[] }): Promise<LLMResult> {
    const usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
    // A tool-less call is the gate interpreter: the mock cannot read free text, so it never guesses.
    if (!tools.length) return { content: "unclear", toolCalls: [], usage };
    const ctx = JSON.parse((messages[1] as { content: string }).content) as AgentContext;
    let lastUser = messages.length - 1;
    while (lastUser >= 0 && messages[lastUser]!.role !== "user") lastUser--;
    const after = messages.slice(lastUser + 1);

    if (after.length === 0) {
      const text = (messages[lastUser] as { content: string }).content;
      const prior = [...messages.slice(0, lastUser)].reverse().find((m) => m.role === "assistant") as { content: string | null } | undefined;
      const calls = firstRound(text, ctx, prior?.content ?? "");
      if (!calls.length) return { content: "Thanks!", toolCalls: [], usage };
      return { content: null, toolCalls: calls.map((c, i) => ({ id: `call_${i}`, name: c.name, arguments: JSON.stringify(c.args) })), usage };
    }

    const assistant = after[0] as Extract<ChatMessage, { role: "assistant" }>;
    const names = new Map((assistant.tool_calls ?? []).map((c) => [c.id, c.function.name]));
    const results = after.flatMap((m) => m.role === "tool" ? [{ name: names.get(m.tool_call_id) ?? "", result: JSON.parse(m.content) as Record<string, unknown> }] : []);
    return { content: finalReply(results), toolCalls: [], usage };
  }
}
