# Dellivery NDR Rescue

A deployable NDR rescue agent with customer web chat (AWB + phone login and tokenized links), optional Twilio WhatsApp messaging, verified TMS write-back pipeline, and role-aware operations console.

The product turns a failed delivery (NDR) into a confirmed delivery plan: it contacts the customer in their preferred language (English, Hindi, Hinglish, Tamil), collects a reattempt / address update / prepaid conversion / RTO / opt-out, writes the change to the TMS with idempotency, and only counts a rescue after the TMS state is verified.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model, and trade-offs, and [docs/discovery.md](docs/discovery.md) for the discovery note.

## Live deployment

- **Live app:** <https://dellivery-ndr-rescue-qdv4.onrender.com>
- **Ops console:** <https://dellivery-ndr-rescue-qdv4.onrender.com/ops>
- **Customer sign in:** <https://dellivery-ndr-rescue-qdv4.onrender.com/chat>
- **Direct customer chat link format:** `https://dellivery-ndr-rescue-qdv4.onrender.com/chat/<token>`

### Production demo ops logins

| Role | Username | Password | Display name |
| --- | --- | --- | --- |
| Admin | `admin` | `Admin@123` | Ops Admin |
| Supervisor | `supervisor` | `Super@123` | Support Supervisor |
| Agent | `agent` | `Agent@123` | Support Agent |

> These are demo evaluation accounts. Rotate the Render environment passwords after evaluation.

### Customer demo logins (`/chat`)

Use the **AWB number as ID** and the **registered phone number as password**:

| AWB (ID) | Phone (password) | Customer | Brand | State |
| --- | --- | --- | --- | --- |
| `DLV5D94100005` | `9238802291` | Lakshmi Pillai | Bewakoof | `needs_ops` — automation paused |
| `DLV5D94100002` | `9358647758` | Karthik Pillai | boAt | `needs_ops` + takeover |
| `DLV5D94100008` | `9604141179` | Ganesh Reddy | Bombay Shaving Co | `open` — automation active |
| `DLV5D94100006` | `9281426063` | Suresh Nair | Lenskart Lite | `payment_pending` |
| `DLV5D94100004` | `9412983058` | Kavya Krishnan | Mamaearth | `rescued` |
| `DLV5D94100001` | `9215336851` | Sneha Yadav | Plum | `rto` |
| `DLV5D94100017` | `9666897381` | Sneha Rao | Snitch | `opted_out` |
| `DLV5D94100003` | `9260626269` | Kavya Rao | Sugar Cosmetics | `closed` |

All customer rows above are synthetic sandbox demo records. Logged-in ops users can also see each conversation's AWB and phone in the queue and detail view.

## Features

- **Customer chat** — AWB + registered-phone login at `/chat` (plus a tokenized `/chat/:token` link), dynamic customer/operator names, shared WhatsApp/web thread with channel labels, reason-aware greeting in four languages, reminder, multilingual LLM-only semantic interpretation (PII-scrubbed, fail-closed to ops), explicit confirmation before any write, and India holiday/festival/strike/weather reality checks before retry confirmation and TMS writes.
- **TMS NDR ingestion** — paginated polling of the open/closed NDR feed with atomic per-AWB deduplication and bounded feed pages, plus admin single-AWB load and eval hooks.
- **Verified write-back** — pre-checks current TMS state, sends an `Idempotency-Key`, claims each write intent with a 10-minute lease, reconciles uncertain outcomes against shipment state, and never marks rescued on a bare 2xx or 5xx. Due or stalled intents are retried by the scheduler with 30-second exponential backoff capped at 15 minutes.
- **Prepaid payment safety** — only exact normalized `PREPAID` (after trim/uppercase and whitespace/hyphen-to-underscore) counts as a paid rescue. `PREPAID_PENDING` moves the conversation to `payment_pending`: the TMS payment link is sent once, the prepaid write is never re-POSTed or retried, and the scheduler rechecks shipment state with GET-only calls until exact `PREPAID` confirms or the attempt fails closed. Unknown payment modes and non-COD cases never receive a prepaid offer.
- **Ops console** — queue filters, conversation detail with full AWB and phone visible to authenticated roles for customer login, channel-labelled messages, timeline, TMS write-back, reply / takeover / flag / release, brand rules, and NDR loading.
- **Metrics** — contacted, rescued/RTO/opted-out/closed, awaiting ops, payment pending, rescue rate, time to first contact, reach within 30 minutes, time to verified outcome, voice follow-ups, cost and cost per rescue.
- **Role-based access control** — named `agent`, `supervisor`, and `admin` accounts with server-enforced capabilities and server-side response minimisation.
- **Optional Twilio WhatsApp chat** — signed inbound webhook maps an Indian WhatsApp number to its active conversation, returns replies as TwiML, deduplicates retried `MessageSid`s, ignores media, forwards ops takeover replies and scheduled reminders through the Twilio Messages API when WhatsApp is configured, and records sanitized delivery evidence.
- **Optional voice follow-up** — opt-in Twilio call after an unanswered reminder, with India phone validation, language-matched TwiML served from a signed HTTPS callback, quiet hours (21:00–09:00 IST), a single-call limit and immediate ops handoff on skip/failure.
- **Pipeline map** — at-a-glance `Loaded → Greeted → Replied → Rescued` funnel plus side exits and live queues.
- **Reliability plumbing** — per-key TMS rate limiting, retry with backoff/`Retry-After`, scheduler reminders/handoffs, background write-intent recovery, Postgres persistence with advisory-lock dedupe, structured audit logs, and query-free request logging.

## Quick start

Requires Node >= 22 and Postgres. The simplest reproducible path:

```bash
docker compose up --build
```

Open <http://localhost:3000> (landing page), <http://localhost:3000/ops> (console), <http://localhost:3000/chat> (customer AWB + phone login), or follow a `/chat/<token>` link from a loaded conversation.

For local development against the Postgres in `docker-compose.yml` (`localhost:55432`):

```bash
npm ci
npm run build
npm start
```

Or run the TypeScript server directly with `npm run dev`, and the Vite dev server with `npm run dev:web` (proxies `/api` to port 3000).

### Sandbox TMS key

```bash
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants \
  -H 'Content-Type: application/json' -d '{"name":"Your Team"}'
```

Sign in as an admin, open **Load NDR**, and enter a sandbox key + AWB. The generated chat link opens the customer view, or the customer can sign in at `/chat` with the AWB (ID) and registered phone (password).

To ingest the whole feed automatically, set `TMS_API_KEY` (or comma-separated `TMS_POLL_API_KEYS`) before starting. The poller sweeps the paginated NDR feed immediately and on `TMS_NDR_POLL_INTERVAL_MS`, deduplicating by AWB. The pilot brief is explicit that the webhook is lossy, so polling is the reliable path. The 2,000-event feed takes 40 pages at 50 records per page, staying below the client-side 24 requests/minute limit. `POST /api/pilot/load` returns `409` if that AWB already has a conversation; evaluation hooks intentionally create fresh conversations for reruns.

## Console accounts and RBAC

Default local-demo accounts (override with the environment variables below before any shared deployment):

- `agent` / `dellivery-agent` — Support Agent.
- `supervisor` / `dellivery-supervisor` — Support Supervisor.
- `admin` / `dellivery-demo` — Ops Admin.

For the evaluation deployment, live demo credentials are documented in [Live deployment](#live-deployment); they are configured through Render environment keys (`OPS_PASSWORD`, `OPS_SUPERVISOR_PASSWORD`, `OPS_AGENT_PASSWORD`) and should be rotated after review. Customer demo logins are listed there and are also visible in the ops queue/detail as AWB (ID) and phone (password).

| Capability | Agent | Supervisor | Admin |
| --- | --- | --- | --- |
| Read conversations and messages | yes | yes | yes |
| Reply / take over, flag, release | yes | yes | yes |
| View AWB + full customer phone for customer login | yes | yes | yes |
| View metrics and pipeline map | yes (no financials) | yes | yes |
| View cost metrics | no | yes | yes |
| Inspect write-back idempotency key and payload | no | yes | yes |
| Open / copy customer chat link | no | no | yes |
| View brand rules | yes (read-only) | yes (read-only) | yes |
| Edit brand rules | no | no | yes |
| Load NDR conversation | no | no | yes |

Security properties enforced in `src/server/app.ts` and `src/server/views.ts`:

- Capability checks run in Fastify pre-handlers; denied authorization and login/ops actions are audit-logged.
- Sessions are signed, HTTP-only cookies (`ndr_ops_session`). The server re-validates the username and role against configured accounts on every request.
- Agents never receive financial totals, `chatPath`, write-back `idempotencyKey`, or write-back `payload` — fields are stripped server-side, not merely hidden in React.
- Terminal conversations reject takeover/flag/release with `409`.
- Login failures return a single generic `Invalid username or password`; repeated failures are throttled per IP.

Design references used for the role model and data minimisation:

- Microsoft Learn — [RBAC least-privilege best practices](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/best-practices)
- OWASP — [Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- OWASP WSTG — [API Excessive Data Exposure](https://wstg.owasp.org/latest/16-API_Testing/03-Excessive_Data_Exposure/)
- NIST — [SP 800-53 Rev. 5](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-53r5.pdf)

## Rescue flow map

The console shows a live pipeline map above the conversation queue:

`Loaded → Greeted → Replied → Rescued`

- **Loaded**: NDR conversations created.
- **Greeted**: opening message sent (`first_contacted_at` present).
- **Replied**: customer responded (`last_user_at` present).
- **Rescued**: TMS-verified delivery plan (`status = rescued`).

Side exits and operational queues are shown separately: **In progress**, **Needs ops**, **Takeover**, **Reminders**, **RTO confirmed**, **Opted out**, and **Closed politely**.

Important semantics: a chat only counts as rescued after a verified reattempt, address update, or prepaid conversion. RTO is a verified outcome, not a rescue. Side queues can overlap (for example a takeover may still be "in progress"), so they are not additive. The footer also reports confirmed write-back intents, which can exceed rescued chats because one chat can require more than one TMS write.

Additional metric definitions:

- `medianTimeToFirstContactMs` is measured from `ndr_attempted_at` (falling back to conversation creation) to the greeting row; `reachWithin30MinRate` uses all conversations as the denominator, so uncontacted conversations count as misses.
- `medianTimeToVerifyMs` is measured from `ndr_attempted_at` to the verified TMS outcome, not from conversation creation.
- `voiceCalls` counts conversations with an initiated voice call (`voice_called_at`). Skipped or failed calls are shown in the timeline but do not increment this count.
- Cost figures are estimates from configured per-message/per-1K-token rates; they are not real WhatsApp/Twilio invoices.

## Optional Twilio voice follow-up

Voice is off by default (`VOICE_CALLS_ENABLED=false`), so the mandatory flow remains "one reminder, then ops handoff". When enabled with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` and a public HTTPS origin (`PUBLIC_BASE_URL`, or Render's automatic `RENDER_EXTERNAL_URL`), the flow is:

1. An unanswered reminder becomes due for handoff.
2. If the phone is invalid, it is within quiet hours (default 21:00–9:00 IST), or the call fails, the customer is not called and the conversation hands off to ops immediately.
3. Otherwise, one Hindi/English/Tamil voice prompt directs the customer back to chat. `voice_called_at` is set and the handoff due time moves by `VOICE_FOLLOWUP_DELAY_MS` (default 10 minutes).
4. If the customer still has not replied when the delayed handoff is due, the conversation goes to ops with reason `no_response_after_voice_followup`; it never redials.
5. A customer reply after the reminder, opt-out, takeover or terminal state cancels the call path.

Twilio fetches a pre-signed, 15-minute TwiML callback from `/api/voice/twiml`; the spoken text is not sent inline in the Twilio request. This matters on Twilio trial accounts, which reject inline `Twiml` and can call only verified recipient numbers. Upgrade the Twilio account before calling unverified customers; trial calls may include Twilio's trial notice.

Voice is a bonus path, not a replacement for reminders or human ownership. It requires a live Twilio number, an upgraded account for customer calls, and public HTTPS deployment before it can be demonstrated in evaluation.

## Optional Twilio WhatsApp chat

WhatsApp is disabled when `WHATSAPP_ENABLED=false` or when `TWILIO_WHATSAPP_FROM` is blank. Setting a sender number turns it on by default; it also needs `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and a public HTTPS origin (`PUBLIC_BASE_URL`, or `RENDER_EXTERNAL_URL` on Render).

1. In Twilio Console, configure the WhatsApp sender's **When a message comes in** webhook as `POST https://<PUBLIC_BASE_URL>/api/whatsapp/inbound`.
2. For Twilio WhatsApp Sandbox testing, activate the sandbox in Console and send its join code from the destination phone first. A trial project with no sender or sandbox cannot receive WhatsApp messages; the sender value must be a real `whatsapp:+...` Twilio WhatsApp sender, not the voice caller ID.
3. Inbound requests must carry a valid `X-Twilio-Signature`; invalid requests get `403`. Valid non-text media, oversized, malformed, or duplicate `MessageSid` requests get an empty `<Response></Response>`.
4. A text message from a valid Indian mobile is matched to the latest active (`open`, `payment_pending`, or `needs_ops`) conversation whose phone has the same last 10 digits. Matched messages use the same LLM-only pipeline as web chat; the reply is returned inline as TwiML and the message is processed at most once via `whatsapp_inbound_messages`. Unmatched numbers get a generic prompt with no order details, and media is never sent to the LLM.
5. When an ops user takes over and replies in the console, the reply is also sent to the phone stored in `whatsapp_threads` using `POST /2010-04-01/Accounts/{AccountSid}/Messages.json`. Delivery results are recorded as `whatsapp_reply_sent` or `whatsapp_reply_failed` timeline events without body/PII in the event detail.

WhatsApp customer-service sessions expire after 24 hours. A scheduled reminder is attempted through the Twilio Messages API and recorded as `reminder_delivered` or `reminder_failed` in the timeline. Freeform proactive reminders only work inside an active customer-service session; outside that window Twilio requires an approved Content template (`TWILIO_WHATSAPP_TEMPLATE_SID` is reserved and the template flow is not implemented yet). Stop `/api/whatsapp/inbound` from hairpinning if using a separate reverse proxy, and keep the public origin stable so Twilio signatures stay valid.

## Configuration

Copy `.env.example` to `.env` or export variables directly.

- Runtime: `PORT` (3000), `LOG_LEVEL`, `APP_SECRET` (>= 16 chars), `DATABASE_URL`.
- TMS: `TMS_BASE`, `TMS_RATE_LIMIT_PER_MINUTE` (default 24, below TMS 30/min), `TMS_REQUEST_TIMEOUT_MS`, `TMS_WRITE_MAX_ATTEMPTS`.
- NDR feed polling: `TMS_API_KEY` or comma-separated `TMS_POLL_API_KEYS`, `TMS_NDR_POLL_ENABLED` (defaults to true when a key is present), `TMS_NDR_POLL_STATUS` (`open` default; `closed` also supported), `TMS_NDR_POLL_INTERVAL_MS` (60000), `TMS_NDR_POLL_MAX_PAGES` (100), `TMS_NDR_POLL_MAX_CONVERSATIONS` (default 8 for the curated demo; 0 = unlimited).
- Console accounts: `OPS_ADMIN_USERNAME` / `OPS_ADMIN_NAME` / `OPS_PASSWORD`; `OPS_SUPERVISOR_USERNAME` / `OPS_SUPERVISOR_NAME` / `OPS_SUPERVISOR_PASSWORD`; `OPS_AGENT_USERNAME` / `OPS_AGENT_NAME` / `OPS_AGENT_PASSWORD`. Usernames are lower-cased and must be unique.
- Session: `SESSION_SECRET` (>= 16 chars), `COOKIE_SECURE` (`true` behind HTTPS in production), `OPS_SESSION_HOURS`.
- Follow-up timing: `REMINDER_DELAY_MS`, `HANDOFF_DELAY_MS`, `SCHEDULER_INTERVAL_MS`, `RUN_SCHEDULER`, `PAYMENT_RECHECK_DELAY_MS` (default 300000, range 1000–86400000; delay before GET-only pending-payment reconciliation).
- Cost model: `OUTBOUND_MESSAGE_COST_INR`, `LLM_COST_PER_1K_TOKENS_INR`.
- LLM semantic interpreter (required for automated replies): `LLM_API_KEY` (empty or `LLM_ENABLED=false` disables automation and fails closed), `LLM_BASE_URL` (your compatible chat-completions endpoint; configured in Render/local env, not documented here), `LLM_MODEL` (your configured model), `LLM_FALLBACK_MODEL` (optional; tried when the primary errors, times out, or returns invalid output), `LLM_TIMEOUT_MS` (4000), `LLM_MIN_CONFIDENCE` (0.7; at least 0.8 for `opt_out`), `LLM_USER_AGENT`, `LLM_ENABLED` (defaults to true when a key is present). Provider endpoint and model are environment configuration.
- Delivery reality checks: `REALITY_CHECK_ENABLED` (true), `REALITY_LIVE_ENABLED` (defaults to true when `EXA_API_KEY` is set), `EXA_API_KEY`, `REALITY_TIMEOUT_MS` (3500), `REALITY_CACHE_TTL_MS` (900000). A static India 2026/2027 holiday calendar is checked first; Exa news search adds strike/weather/cyclone checks and is cached per date+city for 15 minutes. Timeouts, errors, missing keys and unknown results fail open.
- Twilio recipient redirect: `DEMO_REDIRECT_PHONE` (optional Indian mobile in E.164 form, stored only as a Render environment key and never hardcoded). When set, every outbound Twilio WhatsApp message and voice call is diverted through Twilio to this number, including ops replies, reminders, and voice follow-ups.
- Voice follow-up (optional, disabled by default): `VOICE_CALLS_ENABLED`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `PUBLIC_BASE_URL` (HTTPS public origin; falls back to `RENDER_EXTERNAL_URL` on Render), `VOICE_FOLLOWUP_DELAY_MS` (600000), `VOICE_QUIET_START_HOUR` (21), `VOICE_QUIET_END_HOUR` (9), `VOICE_CALL_COST_INR` (0).
- WhatsApp chat (optional; auto-enabled when `TWILIO_WHATSAPP_FROM` is set unless `WHATSAPP_ENABLED=false`): `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` (`whatsapp:+...`), `PUBLIC_BASE_URL`, and reserved `TWILIO_WHATSAPP_TEMPLATE_SID` (required for approved proactive templates outside the 24-hour session window; template sending is not implemented yet).
- Eval hooks: `ENABLE_EVAL_HOOKS` (defaults to true outside production; set true on the evaluation deployment; explicitly disabled in tests).

## API overview

Public/customer:

- `GET /api/health` — database readiness.
- `POST /api/chat/login` `{awb, phone}` — customer sign-in using AWB as ID and registered phone as password; sets an HttpOnly session cookie.
- `GET /api/chat/me`, `POST /api/chat/me/messages`, `POST /api/chat/logout` — customer chat using the login cookie.
- `GET /api/chat/:token`, `POST /api/chat/:token/messages` — customer chat by unguessable capability token.
- `POST /api/whatsapp/inbound` — Twilio WhatsApp webhook, authenticated by `X-Twilio-Signature`; returns TwiML.
- `GET|POST /api/voice/twiml?token=...` — Twilio voice callback authenticated by a short-lived HMAC token; returns XML for valid tokens.

Console:

- `POST /api/auth/login` `{username,password}`; `GET /api/auth/me`; `POST /api/auth/logout`.
- `GET /api/ops/metrics` — role-shaped metrics.
- `GET /api/conversations`, `GET /api/conversations/:id` — role-shaped queue and detail.
- `POST /api/conversations/:id/takeover` `{text}`; `POST /api/conversations/:id/flag` `{flag}`; `POST /api/conversations/:id/release`.
- `GET /api/brands`; `PUT /api/brands/:brand` (admin).
- `POST /api/pilot/load` `{awb,tms_api_key}` (admin; returns `409` when the AWB is already loaded).
- Writes use a 10-minute per-intent lease; a competing worker receives a retry/in-progress result rather than sending a duplicate write.
- The scheduler calls `reconcileDueWriteIntents` on each tick to retry due `unknown`, `failed` (including `PRECHECK_UNAVAILABLE`), `pending`, and stale `in_progress` intents. Recovery never sends a customer message; it updates the conversation status/timeline and moves unresolved failures/conflicts to `needs_ops`. Terminal conversations stop automatic retries (`CONVERSATION_TERMINAL`).
- The scheduler also calls `reconcileDuePaymentRechecks` for `payment_pending` conversations and `payment_pending` intents. It only GETs shipment state; exact `PREPAID` confirms the conversation and intent, updates `lastMessageAt`, records outbound-message cost, and sends one localized confirmation reply; pending state schedules another check, and failed/disappeared/ambiguous state moves to `needs_ops` without another prepaid POST. A customer message during pending can also trigger the same GET-only recheck once. Abuse during pending closes the conversation and stops payment rechecks; interpreter unavailability fails closed to `needs_ops` with the recheck schedule cleared. Abandoned/stale `pending` prepaid intents are reclaimed once, while repeated pending recovery does not resend the pending reply (but delivers a link that became available later).
- A migration re-queues legacy `PRECHECK_UNAVAILABLE` failures with `next_retry_at = NOW()` and adds the `idx_conversations_awb_normalized` expression index used by atomic dedupe, so run the normal startup migration after upgrading.

Eval hooks (only when `ENABLE_EVAL_HOOKS=true`):

- `POST /api/eval/conversations` `{awb,tms_api_key}`.
- `POST /api/eval/conversations/:id/messages` `{text}`.

## Tests and evaluation

```bash
npm run typecheck
npm test
npm run eval:pilot
```

- `npm test` runs Vitest suites (16 files, 163 tests): RBAC and data minimisation in `tests/rbac.test.ts`, paginated NDR/poller deduplication in `tests/polling.test.ts`, write-back conflicts/leases/retry backoff in `tests/writeback.test.ts`, prepaid/payment lifecycle, GET-only reconciliation, fail-closed GET errors and COD/unknown rechecks, pending-intent cleanup, no-re-POST/retry, COD gating, idempotent pending recovery, pending abuse/LLM fail-closed handling and link redaction in `tests/payment.test.ts` (25 tests), background recovery/deduplication in `tests/recovery.test.ts`, greeting recovery in `tests/greeting-recovery.test.ts`, reason-aware multilingual templates in `tests/templates.test.ts`, brand-configured language/tone enforcement in `tests/brand-config.test.ts`, `.env` loading and config parsing in `tests/env.test.ts`, local address extraction across all 55 dataset address cases plus correction and pure-intent cases in `tests/address.test.ts`, LLM-only semantic interpretation/privacy/fail-closed/session semantics in `tests/llm.test.ts` (stub HTTP server; no live LLM key needed), static-calendar/Exa reality checks, cache, fail-open and retry integration in `tests/reality.test.ts`, Twilio voice/callback/quiet-hour/single-call handoff behaviour in `tests/voice.test.ts`, Twilio WhatsApp signatures, normalization, TwiML/REST delivery, webhook idempotency and routing in `tests/whatsapp.test.ts`, demo redirect isolation in `tests/demo-redirect.test.ts`, and scheduled WhatsApp reminder delivery in `tests/reminder.test.ts`.
- `npm run eval:pilot` evaluates the bundled `pilot/sample_conversations.jsonl` against a simulated TMS (300 conversations). The bundled gold uses fixed `day_offset` values, and the mock TMS correctly rejects Sundays:
  - Monday–Thursday and Sunday: expected 300/300.
  - Friday: expected 250/300 (all 50 `day_offset: 2` rows land on Sunday).
  - Saturday: expected 253/300 (all 47 `day_offset: 1` rows land on Sunday).
  The failures are a dataset-date collision, not a conversation/scheduling regression: the agent correctly refuses Sunday and asks for a valid date. Observed Saturday 2026-12-26 result: 253/300 passed, 47 failed, writes=177, replays=0, rescued=136, rescue rate 0.4533, RTO=26, opted out=15, cost total INR 98.40, cost per rescued INR 0.7235. Override the dataset with `PILOT_DATA_PATH`; a 3-row smoke can be run with a small JSONL subset. The payment-enabled mock returns `PREPAID_PENDING` on the prepaid write; for prepaid gold rows the harness verifies `payment_pending`, flips only mock shipment state to exact `PREPAID`, runs a due GET-only recheck, and expects confirmed status/intent plus the pending link and confirmation replies. It also runs payment guard scenarios: an unknown TMS payment mode cannot rescue, an ineligible non-COD precheck makes zero POSTs, pending-to-exact-`PREPAID` confirms via GET-only recheck without a second POST, and a pending recheck that reports `COD` fails closed to `needs_ops` with no second POST or rescue.
- `npm run smoke:tms` is available for a live sandbox key (`TMS_API_KEY`, optional `SMOKE_AWB`); it performs read-only checks against `/v1/ndr`, `/v1/shipments/{awb}`, and optionally `/v1/pincodes/{pincode}`.

## Feature status

| Requirement | Status | Evidence / notes |
| --- | --- | --- |
| M1 Discovery note | Done | `docs/discovery.md` (users, today's process, scope/non-scope, metrics, risks) |
| M2 TMS integration | Done | `src/server/tms.ts`, `ndr-poller.ts`, `writeback.ts`: pagination, 30/min-safe rate limit, retries/backoff, idempotency keys, leases, GET reconciliation, 409 handling, prepaid one-shot |
| M3 Conversation agent | Done | `conversation.ts`, `llm.ts`, `understanding.ts`, `templates.ts`: four languages, reason-aware greetings, retry/address/prepaid/RTO/opt-out/abuse/redirect flows, one reminder, polite close, local address extraction, explicit confirmation |
| M4 Write-back and timeline | Done | Idempotent TMS writes with verification; per-conversation `timeline_events` and `write_intents` |
| M5 Ops console | Done | React console: filters, conversation view, channel-labelled messages, dynamic operator names, takeover/flag/release, metrics, pipeline map, brand rules, AWB + full phone visible to authenticated roles |
| M6 Safety | Done | PII scrub before LLM, no raw customer text/address/phone in logs, no refund/discount promises, STOP/opt-out, fail-closed LLM errors, redacted links in ops views |
| G1 Eval harness + cost per rescue | Done | `scripts/eval-pilot.ts`, `pilot/sample_conversations.jsonl` (300 rows), cost ledger and metrics; `163` tests passing |
| G2 Brand config | Done | `brand_configs` + `BrandRulesPanel.tsx`: tone, allowed actions, languages per brand |
| Bonus voice + pincode check | Done/conditional | `voice.ts` single-call follow-up (needs upgraded Twilio account), pincode serviceability check before address writes, Tamil/Hindi templates |
| Customer auth (demo addition) | Done | `/chat` AWB + registered phone login, HttpOnly session cookie, tokenized `/chat/:token` retained; no OTP provider (documented trade-off) |
| Channel unification | Done | Shared `receiveMessage` pipeline for web + WhatsApp; `messages.meta.channel` labels; Twilio sandbox `join ...` commands ignored; `MessageSid` dedupe |
| Live deployment | Done | Render `https://dellivery-ndr-rescue-qdv4.onrender.com`, health `200`, Render Postgres, 8 curated demo conversations |

Known limitations / production notes: Twilio trial accounts require ContentSid for proactive WhatsApp templates (reserved `TWILIO_WHATSAPP_TEMPLATE_SID`, not implemented); voice trial calls need verified caller IDs; eval hooks are intentionally enabled for the evaluation deployment and should be disabled elsewhere; customer auth is AWB+phone without OTP; AWB/phone visibility is restricted to authenticated ops sessions.

## AI usage log

- **Coding assistance:** an AI coding assistant was used for implementation support, test scaffolding, deployment debugging, documentation, and review. All changes were verified with typecheck, build, tests, and live HTTP/database checks. Tool/provider/model names are intentionally omitted from public documentation.
- **Product LLM:** optional compatible semantic interpreter (`src/server/llm.ts`) configured via environment variables (`LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`). Exact provider and model values are deployment configuration and are not committed. The model only classifies scrubbed customer messages; it never sees raw PII and never owns writes.
- **Evaluation LLM (optional):** delivery-reality hints can use Exa live search when `EXA_API_KEY` is configured; static holiday checks work without external calls.
- **Human controls:** product direction, brand rules, Twilio/TMS credentials, Render environment secrets, and submission decisions remain with the project owner; secrets are stored only in local/Render env and not committed (`.env` is gitignored).

## TMS safety and data handling

- Customer-message interpretation is LLM-only: the configured OpenAI-compatible semantic interpreter classifies every active customer message; the legacy deterministic NLU is not used. Address fields are extracted locally and deterministically before any model call; raw address text is never sent to the LLM. Before any call, a local privacy scrubber extracts line1/landmark/city/pincode, replaces address values with `[address]` and pincode candidates with `[pincode]`, and redacts URLs (`[link]`), e-mails (`[email]`), UPI IDs (`[payment]`), Indian phone numbers (`[phone]`), card/Aadhaar/7+ digit runs and non-year 4–5 digit numbers (`[number]`), alphanumeric identifiers (`[id]`) and customer-name tokens (`[name]`). It bounds recent customer/agent history to the last 8 turns (treated as untrusted data) and never logs raw customer text. The model receives only scrubbed placeholders, is told not to extract address fields, and its output schema contains no address object; address classifications use the local extractor. Responses must be strict JSON validated with Zod and meet confidence thresholds (at least 0.8 for `opt_out`). Missing configuration, provider errors, timeouts and invalid responses fail closed: the conversation moves to `needs_ops`, emits `assistant_unavailable`, sends a localized unavailable reply only if it was not already in `needs_ops`, and makes no TMS write. Empty or low-confidence results take a safe fallback reply. The conversation controller still owns every flow and write.
- Retry reality checks run before a retry is confirmed and again immediately before the TMS write. A static India 2026/2027 holiday calendar is checked first; when live checks are enabled with `EXA_API_KEY`, cached Exa news search checks strike, festival and weather/cyclone disruptions (with city aliases and optional LLM/date hints). A disrupted date clears the pending retry day while keeping the slot and moves the conversation back to date collection; clear or unknown results allow the flow to continue. Missing checker/no API key or failed/unknown checks fail open and never block a retry writing when no disruption is confirmed.
- Customer phone numbers are never logged or sent to the LLM; authenticated admin/supervisor/agent ops views show the AWB and full phone (required for customer AWB+phone login), while public customer views do not expose phone numbers. Customer message text and addresses are not written to server logs. Request logging strips query strings, and unexpected error logs record only the error name.
- TMS requests are rate-limited per key, retried on `429`/`5xx`/network failures, and NDR reads follow `next_page` instead of assuming 50 records is the whole feed. The optional poller creates one conversation per unseen AWB and skips existing AWBs on every run.
- Writes are guarded by idempotency keys, pre-write state checks, state verification/reconciliation, and retry for `429`/`5xx`/network failures.
- Prepaid writes are the one exception to write retry: after prechecking stored COD eligibility and TMS COD-only state, the prepaid intent is issued once with no retry and is accepted as rescued only when a response or subsequent GET proves exact normalized `PREPAID`. `PREPAID_PENDING` never rescues; it parks the conversation/intent in `payment_pending` with a GET-only recheck and never re-POSTs. `COD`, blank, unknown, payment-link-only, and unverified responses fail closed to `needs_ops`. The pending-recheck scheduler is configured by `PAYMENT_RECHECK_DELAY_MS`.
- Operator APIs redact raw URLs to `[link]` in conversation previews, message bodies and intent diagnostics; operator intent views expose only `paymentLinkPresent` (true only for a non-empty string link) and never the raw payment URL. Phone numbers are masked; authorized operators see customer name and delivery address for NDR handling. Payment links, UPI IDs, phone numbers, addresses and customer names are scrubbed before any LLM call.
- Poller, pilot, and manual ingestion deduplicate with a transaction-scoped Postgres advisory lock plus `UPPER(BTRIM(awb))` lookup/insertion, so concurrent workers cannot create two conversations for the same normalized AWB. Eval ingestion bypasses dedupe to support repeat evaluations.
- Write-back intents are claimed atomically with a 10-minute lease and verified before confirmation. Due/stale intents are reconciled by the scheduler without outbound customer messages; failures and conflicts are recorded for ops, and terminal conversations stop retries (`CONVERSATION_TERMINAL`).
- A TMS `409` is reconciled against current shipment state: matching desired state is confirmed, while a genuine conflict is recorded as `conflict` (not `failed`) with the competing next attempt when available. `409` responses are not retried.
- Address updates verify `/v1/pincodes/{pincode}` before writing.
- Write-backs and timeline events record attempts/status codes without exposing secrets to lower-privileged roles.

See [docs/architecture.md](docs/architecture.md) for the state machine, data model, and deployment notes, [docs/discovery.md](docs/discovery.md) for the discovery note, and [docs/research-synthesis.md](docs/research-synthesis.md) for the scenario-by-scenario issue map, market cases, compliance review and prioritized roadmap.
