import { asc } from "drizzle-orm";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageTitle } from "@/components/ui/card";
import { Input, Select, Textarea } from "@/components/ui/input";
import { requireRole } from "@/lib/admin-auth";
import { db, schema } from "@/lib/db";
import { createQuestionAction, deleteQuestionAction, moveQuestionAction, updateQuestionAction } from "../actions";

export const dynamic = "force-dynamic";

const TYPES = ["text", "number", "select", "multiselect", "range", "email"];
const json = (v: unknown) => (v == null ? "" : JSON.stringify(v));

function Fields({ q }: { q?: typeof schema.questions.$inferSelect }) {
  return (
    <>
      <label className="flex flex-col gap-1 text-sm">Question, as the assistant asks it<Textarea name="text" defaultValue={q?.text} rows={2} required /></label>
      <label className="flex flex-col gap-1 text-sm">Type<Select name="field_type" defaultValue={q?.fieldType ?? "text"}>{TYPES.map((t) => <option key={t}>{t}</option>)}</Select></label>
      <label className="flex flex-col gap-1 text-sm">Options (JSON)<Textarea name="options" defaultValue={json(q?.options)} rows={2} className="font-mono" dir="ltr" /></label>
      <label className="flex flex-col gap-1 text-sm">Ask only when (JSON, e.g. {'{"field":"intent","op":"eq","value":"rent"}'})<Textarea name="ask_condition" defaultValue={json(q?.askCondition)} rows={2} className="font-mono" dir="ltr" /></label>
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" name="required" defaultChecked={q?.required ?? true} />Required</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked={q?.active ?? true} />Active</label>
      </div>
    </>
  );
}

export default async function QuestionsPage() {
  await requireRole("owner");
  const rows = await db().select().from(schema.questions).orderBy(asc(schema.questions.order));
  return (
    <>
      <PageTitle>Qualification questions</PageTitle>
      <p className="text-sm text-muted-foreground">The assistant asks these in order, skipping any whose condition does not match. Select options need value/label pairs, e.g. {'[{"value":"buy","label":"Buy"}]'}. Scoring rules refer to question keys and option values.</p>
      <div className="flex flex-col gap-2">
        {rows.map((q) => (
          <Card key={q.key} className="p-3">
            <div className="flex items-start gap-2">
              <div className="flex flex-col gap-1">
                <ActionForm action={moveQuestionAction}>
                  <input type="hidden" name="key" value={q.key} /><input type="hidden" name="direction" value="up" />
                  <Button variant="outline" aria-label={`Move ${q.key} up`}>↑</Button>
                </ActionForm>
                <ActionForm action={moveQuestionAction}>
                  <input type="hidden" name="key" value={q.key} /><input type="hidden" name="direction" value="down" />
                  <Button variant="outline" aria-label={`Move ${q.key} down`}>↓</Button>
                </ActionForm>
              </div>
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer">
                  <span>{q.text}</span>
                  <span className="mt-1 flex flex-wrap gap-1"><Badge>{q.key}</Badge><Badge>{q.fieldType}</Badge>{q.required && <Badge>required</Badge>}{!q.active && <Badge>inactive</Badge>}{q.askCondition != null && <Badge>conditional</Badge>}</span>
                </summary>
                <ActionForm action={updateQuestionAction} className="mt-3 flex flex-col gap-2">
                  <input type="hidden" name="key" value={q.key} />
                  <Fields q={q} />
                  <Button className="self-start">Save</Button>
                </ActionForm>
                <ActionForm action={deleteQuestionAction} className="mt-2">
                  <input type="hidden" name="key" value={q.key} />
                  <Button variant="destructive">Delete</Button>
                </ActionForm>
              </details>
            </div>
          </Card>
        ))}
      </div>
      <Card>
        <h2 className="mb-2 font-medium">New question</h2>
        <ActionForm action={createQuestionAction} resetOnSuccess className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-sm">Key (lowercase, e.g. parking_needed)<Input name="key" pattern="[a-z][a-z0-9_]*" required dir="ltr" /></label>
          <Fields />
          <Button className="self-start">Add</Button>
        </ActionForm>
      </Card>
    </>
  );
}
