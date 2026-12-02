# LeadSaver — project brief

LeadSaver is a general-purpose AI lead qualification and booking assistant that runs over Facebook Messenger or WhatsApp. It ships configured for a real estate agency, but the business name, assistant name, questions, scoring rules, appointment types, opening hours and every message live in the database and are editable in the admin panel, so it can be pointed at any business.

The flow: a lead messages the business (often from an ad), agrees to the privacy terms, answers a few qualification questions in conversation (text or voice), gives a phone number if the channel has not provided one, and is scored hot / warm / cold by deterministic rules. Leads at or above the booking threshold are offered appointment times (consultation call, property viewing, home valuation) and book by replying with a number or in their own words; they can reschedule or cancel in the chat and get a reminder beforehand. The team works from the admin panel: leads with their answers and score breakdown, the bookings calendar, and an inbox of hot leads, new bookings and requests for a human.

Stack: one Next.js 15 app (TypeScript, App Router), self-hosted Inngest for all background work and timers, Postgres 16 + pgvector via Drizzle ORM, all in Docker Compose on a small VPS; Cloudflare R2 for voice notes; DeepSeek (`deepseek-chat`, OpenAI-compatible API) for conversation and extraction; Groq `whisper-large-v3` for speech-to-text; `multilingual-e5-small` on CPU for embeddings.

Rules:
- No AI inference runs on the VPS except embeddings.
- Any work over a few seconds runs as an Inngest function with steps.
- Put the LLM and transcriber behind interfaces (`LLMProvider`, `Transcriber`) so providers can be swapped by env.
- Build so the app runs end-to-end with no third-party secrets except DATABASE_URL and the LLM key: use a MockChannelAdapter, an /admin/simulator chat page, and a local file store in development, all selected by env vars; validate each secret only when its feature is first used.
- `users.phone` is the channel identity: E.164 on WhatsApp and the simulator, `fb:<PSID>` on Messenger. The number the team calls is `users.contact_phone`. Never treat typed text as identity.
- User-facing text is English by default and lives in settings (`messages`, `system_prompt`); `{business_name}`, `{assistant_name}` and `{privacy_url}` are filled in everywhere.
- The LLM never decides a lead's score or tier, and never books a time it was not given: scoring (`lib/scoring.ts`) and availability (`lib/booking.ts`) are deterministic code, and bookings are re-checked under a lock.
- Never send one lead's details to another, or to the LLM in another lead's turn.
- Follow the channel's messaging rules: no free-form sends outside its window (Messenger: 24h, then only approved non-promotional utility templates or a one-time notification token); never retry a send the platform refused (`PermanentSendError`).
- All config (questions, scoring rules, tiers, booking hours and types, messages, templates) lives in the database and is editable from the admin panel, never hard-coded.

## Channels
`CHANNEL` selects the adapter behind `ChannelAdapter`: `mock` (simulator), `messenger` (Facebook Messenger), `whatsapp` (Cloud API) and `openwa` (unofficial gateway via `pnpm openwa`). Conversation, scoring and booking code must stay channel-agnostic: anything specific to one channel goes in its adapter or behind a capability such as `enforcesServiceWindow`. Identity must come from the channel, never from text a user typed.

## Where things are
- `lib/conversation/pipeline.ts` — deterministic preflight: STOP, consent, the contact step, numbered slot picks.
- `lib/conversation/agent.ts`, `tools.ts`, `context.ts` — the LLM tool loop and what it sees.
- `lib/conversation/contact.ts` — the closing step (hot-lead flag, booking offer or hand-off).
- `lib/profile.ts` — question engine and answer validation. `lib/scoring.ts` — lead score. `lib/booking.ts` — slots, booking, cancel, reminders. `lib/time.ts` — timezone math.
- `inngest/functions/index.ts` — message pipeline, embeddings, appointment reminders, outbound queue.

## Commands
- `pnpm db:migrate && pnpm db:seed` — set up the database
- `pnpm dev` + `pnpm dev:inngest` — app and Inngest dev server
- `pnpm openwa` — run the OpenWA gateway locally (first run clones and builds it)
- `pnpm test` — Vitest (needs Postgres + pgvector, uses `TEST_DATABASE_URL`)
- `pnpm simulate` — synthetic leads through the full flow (app and Inngest must be running)
- `pnpm eval:extraction` — extraction eval on real estate enquiries (needs `DEEPSEEK_API_KEY` for a meaningful score)
- `LLM_PROVIDER=mock` runs a deterministic rule-based LLM stand-in for development only.
