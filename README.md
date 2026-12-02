# LeadSaver

AI lead qualification and appointment booking over Facebook Messenger or WhatsApp. An automated assistant greets each enquiry, asks your qualification questions in a natural conversation (text or voice), scores the lead hot / warm / cold with rules you control, and books qualified leads straight into your team's calendar. See `CLAUDE.md` for the brief.

It ships configured for a **real estate agency**: buyers, renters, sellers and investors are asked about property type, area, budget, bedrooms, timeline, financing and whether they already have an agent, then offered a consultation call (or a home valuation visit, for sellers). Everything is editable in the admin panel, so the same app works for any business that qualifies leads and books appointments.

## The conversation

1. **Consent** (deterministic, no AI): the welcome says it is an automated assistant, links the privacy policy and asks for a yes.
2. **Qualification**: the system asks the first question, the assistant the rest, skipping any that don't apply (renters are never asked about mortgages, sellers are asked where the property is). People answer loosely ("around 750k", "ASAP", voice notes) and the assistant stores clean values.
3. **Contact number**: skipped on WhatsApp, where the number is the identity. On Messenger the lead taps "share my number" or types it.
4. **Closing step**: the lead is scored. Hot leads go to the team inbox with a one-line summary. Leads at or above the booking threshold get the next few appointment times, numbered; anyone below it gets a hand-off message (they can still ask for a time).
5. **Booking**: replying "2" books the second time; "anything Thursday afternoon?" gets more times; "can I move it?" reschedules; "cancel" cancels. Every booking is re-checked under a lock, so two leads never get the same slot. A reminder goes out before the appointment.

## Run locally (no third-party secrets needed)

Needs Node 22+, pnpm, and Postgres with pgvector (`brew install pgvector`).

```bash
pnpm install
cp .env.example .env            # then set AUTH_SECRET and ADMIN_PASSWORD
createdb leadsaver && createdb leadsaver_test
pnpm db:migrate && pnpm db:seed
pnpm dev                        # terminal 1
pnpm dev:inngest                # terminal 2
```

Sign in at `/admin`, open **Simulator**, and chat as any phone number. Start with "hi".

| Command | What it does |
| --- | --- |
| `pnpm test` | Unit and integration tests against real Postgres |
| `pnpm simulate` | Synthetic leads through the whole product: qualification, scoring, booking, rescheduling, STOP (app and Inngest running) |
| `LLM_PROVIDER=deepseek pnpm eval:extraction` | Extraction accuracy on real estate enquiries; exits non-zero under 85% |

## Admin panel

| Page | For |
| --- | --- |
| **Dashboard** | New, qualified and booked leads; hot / warm / cold split; last 14 days |
| **Leads** | Search and filter by tier; each lead's answers, score breakdown, appointments, full conversation, pipeline stage |
| **Bookings** | Upcoming and past appointments by day, with notes; mark completed or no-show; cancel (the lead is told) |
| **Inbox** | Hot leads, new bookings, and people asking for a human |
| **Questions** | The qualification questions: wording, type, options, order, and "ask only when" conditions |
| **Scoring & booking** | Business name, assistant name, timezone; hot/warm thresholds; scoring rules; opening hours, appointment types, capacity, notice, reminders |
| **Messages** | The assistant's instructions (system prompt) and every automatic message; channel templates |
| **Channel** | Messenger / WhatsApp setup, pausing the assistant, tester allowlist |

### Adapting it to another business

1. **Scoring & booking → Business**: your name, the assistant's name, timezone and default country code.
2. **Questions**: replace the real estate questions with yours. Keys are what scoring rules refer to.
3. **Scoring & booking → Lead scoring rules**: points per answer. The score is the share of available points a lead earns, so questions that don't apply to someone never count against them.
4. **Scoring & booking → Booking**: your appointment types (e.g. "demo call", "site visit"), opening hours and how many can run at once.
5. **Messages**: adjust the system prompt's first paragraph and rule 8 (what the assistant may and may not advise on) for your industry.

## Adapters, chosen by env

| Env | Development | Production |
| --- | --- | --- |
| `CHANNEL` | `mock` | `messenger` or `whatsapp` |
| `LLM_PROVIDER` | `mock` (rule-based, refused on live channels) | `deepseek` |
| `TRANSCRIBER` | `mock` (looks up `samples/voice/manifest.json`) | `groq` |
| `EMBEDDER` | `e5` or `mock` | `e5` |
| `STORAGE` | `local` | `r2` |

Each secret is checked the first time its feature is used, and the error names what is missing.

## Running on Facebook Messenger

Messenger identifies people by a Page-scoped ID, not a phone number, so once every question is answered the assistant asks for a contact number using Messenger's "share my number" button (typed numbers work too, completed with the default country code).

1. **Facebook Page:** create it, named consistently with your website.
2. **Meta app:** create one at developers.facebook.com, add the **Messenger** product, and connect the Page.
3. **App settings:**
   - **Advanced:** turn on **Require App Secret**.
   - **Basic:** set **Privacy Policy URL** to `https://<your domain>/privacy` and **Data Deletion Instructions URL** to `https://<your domain>/data-deletion`.
4. **Page token:** in Business Settings, create a **System User**, give it the Page, and generate a long-lived Page token with `pages_messaging`. Add `page_utility_messaging` if you will use utility templates.
5. **`.env`:** set `CHANNEL=messenger`, the `MESSENGER_*` values and `PUBLIC_URL`, plus the DeepSeek and Groq keys.
6. **Webhook:** deploy, then set the Messenger webhook to `https://<your domain>/api/messenger/webhook` with your `MESSENGER_VERIFY_TOKEN`.
7. **Page menu:** in **Channel**, press **Apply Messenger setup**. This sets Get Started, the greeting and the menu (talk to a person, delete my data, privacy policy), and subscribes the app to the Page's events.
8. **Response mode:** in Page Settings → Advanced Messaging, set the response mode to **Hybrid** (bot plus humans).
9. **Test:** until App Review, only people with a role on the app (Admin, Developer or Tester) can chat with the bot.
10. **Go public:** request **Advanced Access** for `pages_messaging` with a screencast of a real conversation. Meta asks for Business Verification for Advanced Access.

### Rules the assistant follows, and what you must do too

| Rule | How it is handled |
| --- | --- |
| 24-hour window | Free-form messages only within 24h of the person's last message. Outside it, only approved **utility templates** (set under **Messages**) or a one-time notification token the person gave; otherwise nothing is sent and it is logged. |
| No promotion outside the window | Appointment reminders and updates are utility messages. Keep templates generic ("You have an update about your appointment; reply to see it"). |
| Disclose automation | The welcome says it is an automated AI assistant, and it says so again when it takes back a conversation from a human. |
| Human help | "talk to a person" or the menu's **Talk to a person** goes to the admin inbox. Answer from the Page inbox. |
| Human takeover | A reply typed in the Page inbox silences the assistant for that person (12 hours by default, set on **Channel**). **Hand back to the assistant** on the lead page ends it early. |
| Opt-out | STOP erases immediately and cancels upcoming appointments; the menu's **Delete my data** explains it. Meta keeps its own copy of the thread. |
| Refused sends | Errors such as outside the window or person unavailable are marked failed and never retried. Only rate limits wait and retry. |
| Webhook security | Signed with the app secret, and every Graph call carries `appsecret_proof`. |
| Ads | Real estate ads on Meta are a Special Ad Category (housing): targeting is restricted. Click-to-Messenger ads give a 7-day reply window, which the assistant does not use yet. |

**What you must watch:** Meta restricts Pages that get many blocks or reports. Keep messages short and wanted, and respond to Page Support Inbox notices within 7 days.

## Running on WhatsApp

`CHANNEL=whatsapp` uses the official Cloud API; the sender's number is the lead's identity and contact number, so the contact step is skipped. Add `WHATSAPP_*` for your number, register `https://<your domain>/api/whatsapp/webhook` subscribed to `messages`, and submit templates for `appointment_reminder`, `appointment_update`, `appointment_confirmation` and `lead_followup`; put their names under **Messages**. `CHANNEL=openwa` (an unofficial gateway, `pnpm openwa`) is also supported for testing; it carries a risk of the number being banned.

## Going live (VPS)

1. **Try the real LLM.** Add `DEEPSEEK_API_KEY`, then run `LLM_PROVIDER=deepseek pnpm eval:extraction`. Tune the system prompt under **Messages** if it scores under 85%. Rerun `pnpm simulate` with `LLM_PROVIDER=deepseek`: the script was written around the mock's wording, so differences need reading rather than assuming failure.
2. **Prepare the VPS.** Copy your SSH key to the server, then run `sudo bash deploy/harden.sh deploy`. Confirm `ssh deploy@server` in a new terminal before closing the old one. Create `/opt/leadsaver`, owned by `deploy`.
3. **Create `/opt/leadsaver/.env`** from `.env.example` with your `CHANNEL`, `LLM_PROVIDER=deepseek TRANSCRIBER=groq STORAGE=r2`, `DOMAIN`, `PUBLIC_URL`, and generate `POSTGRES_PASSWORD`, `AUTH_SECRET`, `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` (`openssl rand -hex 32`). The signing key must be hex.
4. **Create two private R2 buckets**: media and backups. Add the backup cron from the top of `deploy/backup.sh`, then run it once by hand and restore that dump somewhere to prove it works.
5. **Deploy.** Add repository secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` (`ssh-keyscan -H server`) and variable `DEPLOY_ENABLED=true`. Point DNS at the VPS, then push to `main`. For a private repo, the VPS also needs lasting GHCR read access. Set the variables `DOMAIN` and `UPTIME_ENABLED=true` afterwards.
6. **Set up the business** under **Scoring & booking**: name, timezone, opening hours, appointment types. Then take a real phone through the whole flow, including a voice note and a booking.

## Roles

- **owner**: everything.
- **agent**: leads, bookings and the inbox (they see conversations, since they call these people back). No settings, questions, channel setup or simulator.

Add an agent with SQL for now: insert into `admin_users` with a bcrypt hash and role `agent`.
