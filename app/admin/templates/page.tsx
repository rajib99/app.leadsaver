import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { notificationTopics } from "@/lib/conversation/notification-tokens";
import { getSetting } from "@/lib/settings";
import { DEFAULT_MESSAGES } from "@/lib/settings-defaults";
import { saveMessagesAction, saveTemplatesAction } from "../actions";

export const dynamic = "force-dynamic";

const TEMPLATE_KEYS = ["appointment_confirmation", "appointment_reminder", "appointment_update", "lead_followup"];

export default async function TemplatesPage() {
  await requireRole("owner");
  const [perMin, perDay, lang, templates, messages, prompt, mtemplates, gatePrompt, topics, greeting] = await Promise.all([
    getSetting<number>("rate_limit_per_minute"), getSetting<number>("rate_limit_per_day"), getSetting<string>("template_language"),
    getSetting<Record<string, string>>("templates"), getSetting<Record<string, string>>("messages"), getSetting<string>("system_prompt"),
    getSetting<Record<string, string>>("messenger_templates"), getSetting<string>("gate_interpret_prompt"),
    notificationTopics(), getSetting<string>("messenger_greeting"),
  ]);
  const merged = { ...DEFAULT_MESSAGES, ...messages };
  return (
    <>
      <PageTitle>Messages &amp; templates</PageTitle>
      <ActionForm action={saveMessagesAction}>
        <Card className="flex flex-col gap-3">
          <h2 className="font-medium">Assistant instructions (system prompt)</h2>
          <p className="text-sm text-muted-foreground">{"{business_name}"} and {"{assistant_name}"} are filled in from Scoring &amp; booking → Business.</p>
          <Textarea name="system_prompt" defaultValue={prompt} rows={16} aria-label="System prompt" required />
          <h2 className="mt-2 font-medium">Consent answer interpreter</h2>
          <p className="text-sm text-muted-foreground">Used only when a reply to the consent question is not a plain yes or no. The model must answer one word: yes, no or unclear.</p>
          <Textarea name="gate_interpret_prompt" defaultValue={gatePrompt} rows={6} dir="ltr" aria-label="gate_interpret_prompt" required />
          <h2 className="mt-2 font-medium">Automatic messages</h2>
          <p className="text-sm text-muted-foreground">Keep the parts in braces, such as {"{when}"} or {"{slots}"}: the system fills them in. Empty restores the default.</p>
          {Object.entries(merged).map(([k, v]) => (
            <label key={k} className="flex flex-col gap-1 text-sm">{k}<Textarea name={`msg_${k}`} defaultValue={v} rows={3} /></label>
          ))}
          <Button className="self-start">Save</Button>
        </Card>
      </ActionForm>
      <ActionForm action={saveTemplatesAction}>
        <Card className="flex flex-col gap-3">
          <h2 className="font-medium">Limits</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">Messages per minute per lead<Input type="number" name="rate_limit_per_minute" defaultValue={perMin} min="1" required /></label>
            <label className="flex flex-col gap-1 text-sm">Messages per day per lead<Input type="number" name="rate_limit_per_day" defaultValue={perDay} min="1" required /></label>
          </div>
          <h2 className="mt-2 font-medium">Messenger</h2>
          <label className="flex flex-col gap-1 text-sm">Greeting shown before the first message (max 160 characters)<Input name="messenger_greeting" defaultValue={greeting} maxLength={160} /></label>
          <p className="text-sm text-muted-foreground">Outside 24 hours Messenger only accepts approved UTILITY templates. Keep them generic (&quot;You have an update about your appointment; reply to see it&quot;). Empty, refused or paused: the one-time notification below is used, else nothing is sent and the assistant shows it when the lead next writes.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {TEMPLATE_KEYS.map((k) => (
              <label key={k} className="flex flex-col gap-1 text-sm">{k}<Input name={`mtemplate_${k}`} defaultValue={mtemplates[k] ?? ""} dir="ltr" /></label>
            ))}
          </div>
          <h3 className="mt-2 font-medium">One-time notifications</h3>
          <p className="text-sm text-muted-foreground">Asked once at a natural pause (qualification done, appointment booked). Title: the opt-in card, max 65 characters. Message: the single later alert; keep it generic.</p>
          {Object.entries(topics).map(([k, t]) => (
            <fieldset key={k} className="grid grid-cols-1 gap-2 rounded-md border p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-medium">{k}</legend>
              <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name={`otn_${k}_enabled`} defaultChecked={t.enabled} />Ask for this topic</label>
              <label className="flex flex-col gap-1 text-sm">Title<Input name={`otn_${k}_title`} defaultValue={t.title} maxLength={65} /></label>
              <label className="flex flex-col gap-1 text-sm">Message<Textarea name={`otn_${k}_message`} defaultValue={t.message} rows={2} /></label>
            </fieldset>
          ))}
          <h2 className="mt-2 font-medium">WhatsApp template names</h2>
          <p className="text-sm text-muted-foreground">Outside 24 hours only approved templates can be sent. Empty means the message is skipped and logged; the assistant mentions it when the lead returns.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {TEMPLATE_KEYS.map((k) => (
              <label key={k} className="flex flex-col gap-1 text-sm">{k}<Input name={`template_${k}`} defaultValue={templates[k] ?? ""} dir="ltr" /></label>
            ))}
            <label className="flex flex-col gap-1 text-sm">Language code<Input name="template_language" defaultValue={lang} dir="ltr" /></label>
          </div>
          <Button className="self-start">Save</Button>
        </Card>
      </ActionForm>
    </>
  );
}
