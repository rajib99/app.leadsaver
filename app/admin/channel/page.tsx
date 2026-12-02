import { desc, like, or } from "drizzle-orm";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { messengerStatus } from "@/lib/channel/messenger";
import { sessionState } from "@/lib/channel/openwa-session";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { getSetting, timezone } from "@/lib/settings";
import { formatWhen } from "@/lib/time";
import {
  applyMessengerSetupAction, connectWhatsAppAction, disconnectWhatsAppAction, saveAllowlistAction, saveTakeoverHoursAction, setBotPausedAction,
} from "../actions";
import { LiveStatus } from "./live";

export const dynamic = "force-dynamic";

export default async function ChannelPage() {
  await requireRole("owner");
  const channel = env.channel();
  const [allowlist, enabled, paused, takeoverHours, tz] = await Promise.all([
    getSetting<string[]>("live_allowlist"), getSetting<boolean>("live_allowlist_enabled"), getSetting<boolean>("bot_paused"), getSetting<number>("human_takeover_hours"), timezone(),
  ]);
  const llm = env.llmProvider();
  const openwa = channel === "openwa" ? await sessionState() : null;
  const messenger = channel === "messenger" ? await messengerStatus() : null;
  const events = await db().select().from(schema.auditLog)
    .where(or(like(schema.auditLog.action, "session.%"), like(schema.auditLog.action, "messenger.%"), like(schema.auditLog.action, "conversation.human_takeover")))
    .orderBy(desc(schema.auditLog.createdAt)).limit(10);

  return (
    <>
      <PageTitle>Channel</PageTitle>
      <Card className="flex flex-wrap items-center gap-2"><span>Channel:</span><Badge>{channel}</Badge><span>LLM:</span><Badge>{llm}</Badge></Card>
      {llm === "mock" && channel !== "mock" && <Card role="alert" className="border-destructive">LLM_PROVIDER=mock cannot talk to real people. Set an LLM API key.</Card>}

      {channel === "messenger" && (
        <Card className="flex flex-col gap-3">
          <h2 className="font-medium">Facebook Messenger</h2>
          {messenger?.ok
            ? <p>Page connected: <strong>{messenger.page}</strong></p>
            : <p role="alert" className="text-destructive">The Page token is not working: {messenger?.error}</p>}
          <p className="text-sm text-muted-foreground">In the Meta app's Webhooks, use this URL: <code className="break-all">{env.publicUrl()}/api/messenger/webhook</code></p>
          <p className="text-sm text-muted-foreground">This button sets Get Started, the greeting and the menu (talk to a person, delete my data, privacy policy), and subscribes the app to the Page's events.</p>
          <ActionForm action={applyMessengerSetupAction}><Button>Apply Messenger setup</Button></ActionForm>
          <ActionForm action={saveTakeoverHoursAction} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">Hours the assistant stays quiet after someone replies from the Page inbox
              <Input type="number" name="human_takeover_hours" min="1" max="168" defaultValue={takeoverHours} className="w-32" />
            </label>
            <Button variant="outline">Save</Button>
          </ActionForm>
        </Card>
      )}

      {channel === "openwa" && (
        <Card className="flex flex-col gap-3">
          {openwa?.restriction && <p role="alert" className="font-medium text-destructive">WhatsApp has restricted this number ({openwa.restriction.kind ?? "unknown"}).</p>}
          <LiveStatus />
          <ActionForm action={connectWhatsAppAction}><Button>{openwa?.exists ? "Reconnect" : "Start connection"}</Button></ActionForm>
        </Card>
      )}

      <Card className="flex flex-col gap-3">
        <h2 className="font-medium">Pause the assistant</h2>
        <p className="text-sm text-muted-foreground">While paused, messages are held and answered on resume (those from the last 24 hours). STOP always works.</p>
        <ActionForm action={setBotPausedAction}>
          <input type="hidden" name="paused" value={String(!paused)} />
          <Button variant={paused ? "default" : "outline"}>{paused ? "Resume the assistant" : "Pause the assistant"}</Button>
        </ActionForm>
        {paused && <p role="status" className="font-medium">The assistant is paused.</p>}
      </Card>

      {(channel === "openwa" || channel === "whatsapp") && (
        <Card>
          <ActionForm action={saveAllowlistAction} className="flex flex-col gap-3">
            <h2 className="font-medium">Tester allowlist</h2>
            <p className="text-sm text-muted-foreground">When on, the assistant only answers these numbers; messages from anyone else are not even stored.</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={enabled} />Only answer numbers on the list</label>
            <label className="flex flex-col gap-1 text-sm">Numbers in international format (one per line)
              <Textarea name="allowlist" rows={4} defaultValue={allowlist.join("\n")} dir="ltr" className="font-mono" />
            </label>
            <Button className="self-start">Save</Button>
          </ActionForm>
        </Card>
      )}
      {channel === "messenger" && (
        <Card><p className="text-sm text-muted-foreground">Messenger has no allowlist here: until App Review, Meta itself only lets people with an Admin, Developer or Tester role on the app message the Page.</p></Card>
      )}

      {events.length > 0 && (
        <Card>
          <h2 className="mb-2 font-medium">Recent events</h2>
          <ul className="text-sm">
            {events.map((e) => (
              <li key={e.id} className="break-words border-t py-1">{formatWhen(e.createdAt, tz)} · {e.action}</li>
            ))}
          </ul>
        </Card>
      )}

      {channel === "openwa" && openwa?.exists && (
        <Card className="flex flex-col gap-2 border-destructive">
          <h2 className="font-medium">Unlink the number</h2>
          <ActionForm action={disconnectWhatsAppAction} className="flex gap-2">
            <Input name="confirm" placeholder="UNLINK" aria-label="Confirm" autoComplete="off" />
            <Button variant="destructive">Unlink</Button>
          </ActionForm>
        </Card>
      )}
    </>
  );
}
