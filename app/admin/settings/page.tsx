import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { bookingSettings } from "@/lib/booking";
import type { Tiers } from "@/lib/scoring";
import { getSetting } from "@/lib/settings";
import type { ScoringRule } from "@/lib/settings-defaults";
import { saveBookingAction, saveBusinessSettingsAction, saveScoringAction } from "../actions";

export const dynamic = "force-dynamic";

const DAYS = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"]] as const;

export default async function SettingsPage() {
  await requireRole("owner");
  const [business, assistant, tz, cc, tiers, rules, booking] = await Promise.all([
    getSetting<string>("business_name"), getSetting<string>("assistant_name"), getSetting<string>("timezone"), getSetting<string>("default_country_code"),
    getSetting<Tiers>("lead_tiers"), getSetting<ScoringRule[]>("lead_scoring"), bookingSettings(),
  ]);
  const field = (name: string, label: string, value: string | number, props: Record<string, unknown> = {}) => (
    <label className="flex flex-col gap-1 text-sm">{label}<Input name={name} defaultValue={value} required {...props} /></label>
  );
  return (
    <>
      <PageTitle>Scoring &amp; booking</PageTitle>

      <ActionForm action={saveBusinessSettingsAction}>
        <Card className="flex flex-col gap-3">
          <h2 className="font-medium">Business</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {field("business_name", "Business name", business)}
            {field("assistant_name", "Assistant name", assistant)}
            {field("timezone", "Timezone (IANA, e.g. America/New_York)", tz, { dir: "ltr" })}
            {field("default_country_code", "Default country code for typed numbers", cc, { dir: "ltr" })}
            {field("tier_hot", "Hot lead: score at least", tiers.hot, { type: "number", min: 0, max: 100 })}
            {field("tier_warm", "Warm lead: score at least", tiers.warm, { type: "number", min: 0, max: 100 })}
          </div>
          <Button className="self-start">Save</Button>
        </Card>
      </ActionForm>

      <ActionForm action={saveScoringAction}>
        <Card className="flex flex-col gap-3">
          <h2 className="font-medium">Lead scoring rules</h2>
          <p className="text-sm text-muted-foreground">
            Each rule awards points from one answer (by question key). <code>map</code>: points per option value. <code>answered</code>: points for any answer
            (except &quot;declined&quot;). <code>range</code>: points for a number between min and max. A lead&apos;s score is the points earned out of the points available
            to them (rules for questions that do not apply to them are skipped), from 0 to 100. Saving rescores every lead.
          </p>
          <Textarea name="lead_scoring" defaultValue={JSON.stringify(rules, null, 2)} rows={18} className="font-mono" dir="ltr" aria-label="Scoring rules (JSON)" required />
          <Button className="self-start">Save and rescore</Button>
        </Card>
      </ActionForm>

      <ActionForm action={saveBookingAction}>
        <Card className="flex flex-col gap-3">
          <h2 className="font-medium">Booking</h2>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={booking.enabled} />Offer appointment times at the end of qualification</label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {field("min_score_to_offer", "Offer times to leads scoring at least", booking.min_score_to_offer, { type: "number", min: 0, max: 100 })}
            {field("offer_count", "Times offered at once", booking.offer_count, { type: "number", min: 1, max: 9 })}
            {field("capacity", "Appointments at the same time (agents)", booking.capacity, { type: "number", min: 1 })}
            {field("slot_step_minutes", "Start times every (minutes)", booking.slot_step_minutes, { type: "number", min: 5 })}
            {field("days_ahead", "Book up to (days ahead)", booking.days_ahead, { type: "number", min: 1 })}
            {field("min_notice_hours", "Minimum notice (hours)", booking.min_notice_hours, { type: "number", min: 0, step: "any" })}
            {field("reminder_hours_before", "Reminder (hours before)", booking.reminder_hours_before, { type: "number", min: 0, step: "any" })}
            {field("default_type", "Default appointment type (key)", booking.default_type, { dir: "ltr" })}
          </div>
          <fieldset className="flex flex-col gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Opening hours ({tz})</legend>
            {DAYS.map(([key, label]) => {
              const h = booking.hours[key];
              return (
                <div key={key} className="flex flex-wrap items-center gap-2 text-sm">
                  <label className="flex w-32 items-center gap-2"><input type="checkbox" name={`${key}_open`} defaultChecked={!!h} />{label}</label>
                  <Input type="time" name={`${key}_from`} defaultValue={h?.[0] ?? "09:00"} className="w-32" aria-label={`${label} opens`} />
                  <span>to</span>
                  <Input type="time" name={`${key}_to`} defaultValue={h?.[1] ?? "17:00"} className="w-32" aria-label={`${label} closes`} />
                </div>
              );
            })}
          </fieldset>
          <label className="flex flex-col gap-1 text-sm">Appointment types (JSON: key, label as said to the lead, minutes)
            <Textarea name="appointment_types" defaultValue={JSON.stringify(booking.appointment_types, null, 2)} rows={8} className="font-mono" dir="ltr" required />
          </label>
          <label className="flex flex-col gap-1 text-sm">Type offered by answer (JSON: a question key and answer → type; others get the default)
            <Textarea name="type_by_answer" defaultValue={JSON.stringify(booking.type_by_answer)} rows={2} className="font-mono" dir="ltr" required />
          </label>
          <Button className="self-start">Save</Button>
        </Card>
      </ActionForm>
    </>
  );
}
