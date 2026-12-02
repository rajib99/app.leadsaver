import { asc, desc, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { TierBadge } from "@/components/tier-badge";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { appointmentType, bookingSettings } from "@/lib/booking";
import { db, schema } from "@/lib/db";
import { computeLeadScore } from "@/lib/scoring";
import { getSetting, timezone } from "@/lib/settings";
import type { ScoringRule } from "@/lib/settings-defaults";
import { formatWhen } from "@/lib/time";
import { endTakeoverAction, eraseUserAction, setBlockedAction, setStageAction } from "../../actions";

export const dynamic = "force-dynamic";

const show = (v: unknown, options: unknown) => {
  const label = Array.isArray(options) ? (options as { value: string; label: string }[]).find((o) => o.value === v)?.label : undefined;
  return label ?? (typeof v === "string" ? v : JSON.stringify(v));
};

export default async function LeadPage({ params }: { params: Promise<{ phone: string }> }) {
  const { role } = await requireRole("owner", "agent");
  const phone = decodeURIComponent((await params).phone);
  const d = db();
  const [user] = await d.select().from(schema.users).where(eq(schema.users.phone, phone));
  if (!user) notFound();
  const [answers, questions, messages, appts, tz, cfg, rules] = await Promise.all([
    d.select().from(schema.profileAnswers).where(eq(schema.profileAnswers.phone, phone)),
    d.select().from(schema.questions).orderBy(asc(schema.questions.order)),
    // Agents see the conversation too: they call these people back.
    d.select().from(schema.messages).where(eq(schema.messages.phone, phone)).orderBy(asc(schema.messages.createdAt)).limit(500),
    d.select().from(schema.appointments).where(eq(schema.appointments.phone, phone)).orderBy(desc(schema.appointments.startsAt)),
    timezone(), bookingSettings(), getSetting<ScoringRule[]>("lead_scoring"),
  ]);
  const byKey = new Map(answers.map((a) => [a.questionKey, a]));
  const { lines } = computeLeadScore(rules, questions, Object.fromEntries(answers.map((a) => [a.questionKey, a.value])));
  const extra = answers.filter((a) => !questions.some((q) => q.key === a.questionKey));

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <PageTitle>{user.name ?? phone}</PageTitle>
        <TierBadge tier={user.leadTier} score={user.leadScore} />
        {user.qualifiedAt ? <Badge>qualified</Badge> : <Badge>{user.status === "active" ? "in progress" : user.status.replace(/_/g, " ")}</Badge>}
      </div>
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>Phone: <strong>{user.contactPhone ? <a className="underline" href={`tel:${user.contactPhone}`}>{user.contactPhone}</a> : "not given yet"}</strong></span>
          {user.contactPhoneSource && <Badge>{user.contactPhoneSource.replace(/_/g, " ")}</Badge>}
          <span>Email: <strong>{user.email ? <a className="underline" href={`mailto:${user.email}`}>{user.email}</a> : "—"}</strong></span>
          <ActionForm action={setStageAction} className="ml-auto flex items-center gap-2">
            <input type="hidden" name="phone" value={phone} />
            <label className="flex items-center gap-2 text-sm">Stage
              <Select name="stage" defaultValue={user.stage} className="w-36">
                {["new", "contacted", "appointment", "won", "lost"].map((s) => <option key={s}>{s}</option>)}
              </Select>
            </label>
            <Button variant="outline">Save</Button>
          </ActionForm>
        </div>
        {user.humanUntil && user.humanUntil.getTime() > Date.now() && (
          <div className="flex flex-wrap items-center gap-2">
            <span>Someone is replying from the Page inbox; the assistant stays quiet until {formatWhen(user.humanUntil, tz)}.</span>
            <ActionForm action={endTakeoverAction} className="ml-auto"><input type="hidden" name="phone" value={phone} /><Button variant="outline">Hand back to the assistant</Button></ActionForm>
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-x-auto">
          <h2 className="mb-2 font-medium">Qualification</h2>
          <table className="w-full text-sm"><tbody>
            {questions.filter((q) => byKey.has(q.key)).map((q) => {
              const a = byKey.get(q.key)!;
              return (
                <tr key={q.key} className="border-t align-top"><th className="p-1 text-left font-normal text-muted-foreground">{q.key.replace(/_/g, " ")}</th>
                  <td className="break-words p-1">{show(a.value, q.options)}</td>
                  <td className="p-1 text-xs text-muted-foreground">{a.source} {a.confidence}</td></tr>
              );
            })}
            {extra.map((a) => (
              <tr key={a.id} className="border-t"><th className="p-1 text-left font-normal text-muted-foreground">{a.questionKey}</th><td className="p-1">{show(a.value, null)}</td><td className="p-1 text-xs text-muted-foreground">retired question</td></tr>
            ))}
            {answers.length === 0 && <tr><td className="p-1 text-muted-foreground">No answers yet.</td></tr>}
          </tbody></table>
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <h2 className="mb-2 font-medium">Score breakdown</h2>
            <ul className="text-sm">
              {lines.map((l) => <li key={l.key} className="flex justify-between border-t py-1"><span>{l.key.replace(/_/g, " ")}</span><span className="tabular-nums">{l.earned} / {l.max}</span></li>)}
              {lines.length === 0 && <li className="text-muted-foreground">No scoring rules apply yet.</li>}
            </ul>
          </Card>
          <Card>
            <h2 className="mb-2 font-medium">Appointments</h2>
            <ul className="text-sm">
              {appts.map((a) => (
                <li key={a.id} className="border-t py-1">{appointmentType(cfg, a.type)?.label ?? a.type} · {formatWhen(a.startsAt, tz)} · <Badge>{a.status.replace(/_/g, " ")}</Badge>{a.notes && <p className="text-muted-foreground">{a.notes}</p>}</li>
              ))}
              {appts.length === 0 && <li className="text-muted-foreground">None yet.</li>}
            </ul>
          </Card>
        </div>
      </div>

      <Card>
        <h2 className="mb-2 font-medium">Conversation</h2>
        <ol className="flex flex-col gap-2">
          {messages.map((m) => (
            <li key={m.id} className={`max-w-[85%] rounded-lg p-2 text-sm ${m.direction === "inbound" ? "self-start bg-muted" : "self-end border"}`}>
              {m.type === "voice" && m.mediaKey && <audio controls preload="none" src={`/api/admin/media?key=${encodeURIComponent(m.mediaKey)}`} className="mb-1 w-56 max-w-full" />}
              {(m.type === "image" || m.type === "document") && <span className="text-xs text-muted-foreground">[{m.type === "image" ? "photo" : "file"}, not downloaded] </span>}
              <p className="whitespace-pre-wrap break-words">{m.transcript ?? m.rawText}</p>
              <p className="mt-1 text-xs text-muted-foreground">{formatWhen(m.createdAt, tz)}{m.direction === "outbound" && ` · ${m.status.replace(/_/g, " ")}`}{m.usageSeconds != null && ` · ${m.usageSeconds}s`}</p>
            </li>
          ))}
        </ol>
      </Card>

      {role === "owner" && (
        <>
          <Card className="flex flex-wrap items-center gap-2">
            <span className="break-all text-sm text-muted-foreground">Channel id: {phone}</span>{user.blocked && <Badge>blocked</Badge>}
            <ActionForm action={setBlockedAction} className="ml-auto">
              <input type="hidden" name="phone" value={phone} /><input type="hidden" name="blocked" value={String(!user.blocked)} />
              <Button variant="outline">{user.blocked ? "Unblock" : "Block"}</Button>
            </ActionForm>
          </Card>
          <Card className="flex flex-col gap-2 border-destructive">
            <h2 className="font-medium">Erase all data</h2>
            <p className="text-sm text-muted-foreground">Answers, voice notes and the conversation are permanently deleted, and upcoming appointments cancelled. Type ERASE to confirm.</p>
            <ActionForm action={eraseUserAction} redirectTo="/admin/leads" className="flex gap-2">
              <input type="hidden" name="phone" value={phone} />
              <Input name="confirm" placeholder="ERASE" aria-label="Confirm" autoComplete="off" />
              <Button variant="destructive">Erase</Button>
            </ActionForm>
          </Card>
        </>
      )}
    </>
  );
}
