# Dellivery NDR Rescue

A deployable WhatsApp-style NDR rescue agent, verified TMS write-back pipeline, and role-aware operations console.

The product turns a failed delivery (NDR) into a confirmed delivery plan: it contacts the customer in their preferred language (English, Hindi, Hinglish, Tamil), collects a reattempt / address update / prepaid conversion / RTO / opt-out, writes the change to the TMS with idempotency, and only counts a rescue after the TMS state is verified.

## Features

- **Customer chat** — tokenized chat link, reason-aware greeting in four languages, reminder, multilingual LLM-only semantic interpretation (PII-scrubbed, fail-closed to ops), explicit confirmation before any write, and India holiday/festival/strike/weather reality checks before retry confirmation and TMS writes.
- **TMS NDR ingestion** — paginated polling of the open/closed NDR feed with atomic per-AWB deduplication and bounded feed pages, plus admin single-AWB load and eval hooks.
- **Verified write-back** — pre-checks current TMS state, sends an `Idempotency-Key`, claims each write intent with a 10-minute lease, reconciles uncertain outcomes against shipment state, and never marks rescued on a bare 2xx or 5xx. Due or stalled intents are retried by the scheduler with 30-second exponential backoff capped at 15 minutes.
- **Ops console** — queue filters, conversation detail (messages, timeline, TMS write-back), reply / takeover / flag / release, brand rules, and pilot loading.
- **Metrics** — contacted, rescued/RTO/opted-out/closed, awaiting ops, rescue rate, time to first contact, reach within 30 minutes, time to verified outcome, voice follow-ups, cost and cost per rescue.
- **Role-based access control** — named `agent`, `supervisor`, and `admin` accounts with server-enforced capabilities and server-side response minimisation.
- **Optional voice follow-up** — opt-in Twilio call after an unanswered reminder, with India phone validation, language-matched TwiML, quiet hours (21:00–09:00 IST), a single-call limit and immediate ops handoff on skip/failure.
- **Pipeline map** — at-a-glance `Loaded → Greeted → Replied → Rescued` funnel plus side exits and live queues.
- **Reliability plumbing** — per-key TMS rate limiting, retry with backoff/`Retry-After`, scheduler reminders/handoffs, background write-intent recovery, Postgres persistence with advisory-lock dedupe, structured audit logs, and query-free request logging.

## Quick start

Requires Node >= 22 and Postgres. The simplest reproducible path:

```bash
docker compose up --build
```

Open <http://localhost:3000> (landing page), <http://localhost:3000/ops> (console), or follow a `/chat/<token>` link from a loaded conversation.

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

Sign in as an admin, open **Load pilot**, and enter a sandbox key + AWB. The generated chat link opens the customer view.

To ingest the whole feed automatically, set `TMS_API_KEY` (or comma-separated `TMS_POLL_API_KEYS`) before starting. The poller sweeps the paginated NDR feed immediately and on `TMS_NDR_POLL_INTERVAL_MS`, deduplicating by AWB. The pilot brief is explicit that the webhook is lossy, so polling is the reliable path. The 2,000-event feed takes 40 pages at 50 records per page, staying below the client-side 24 requests/minute limit. `POST /api/pilot/load` returns `409` if that AWB already has a conversation; evaluation hooks intentionally create fresh conversations for reruns.

## Console accounts and RBAC

Default local-demo accounts (override with the environment variables below before any shared deployment):

- `agent` / `dellivery-agent` — Support Agent.
- `supervisor` / `dellivery-supervisor` — Support Supervisor.
- `admin` / `dellivery-demo` — Ops Admin.

| Capability | Agent | Supervisor | Admin |
| --- | --- | --- | --- |
| Read conversations and messages | yes | yes | yes |
| Reply / take over, flag, release | yes | yes | yes |
| View metrics and pipeline map | yes (no financials) | yes | yes |
| View cost metrics | no | yes | yes |
| Inspect write-back idempotency key and payload | no | yes | yes |
| Open / copy customer chat link | no | no | yes |
| View brand rules | yes (read-only) | yes (read-only) | yes |
| Edit brand rules | no | no | yes |
| Load pilot conversation | no | no | yes |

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

Voice is off by default (`VOICE_CALLS_ENABLED=false`), so the mandatory flow remains "one reminder, then ops handoff". When enabled with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM_NUMBER`, the flow is:

1. An unanswered reminder becomes due for handoff.
2. If the phone is invalid, it is within quiet hours (default 21:00–9:00 IST), or the call fails, the customer is not called and the conversation hands off to ops immediately.
3. Otherwise, one Hindi/English/Tamil voice prompt directs the customer back to chat. `voice_called_at` is set and the handoff due time moves by `VOICE_FOLLOWUP_DELAY_MS` (default 10 minutes).
4. If the customer still has not replied when the delayed handoff is due, the conversation goes to ops with reason `no_response_after_voice_followup`; it never redials.
5. A customer reply after the reminder, opt-out, takeover or terminal state cancels the call path.

Voice is a bonus path, not a replacement for reminders or human ownership. It requires a live Twilio number and public deployment before it can be demonstrated in evaluation.

## Configuration

Copy `.env.example` to `.env` or export variables directly.

- Runtime: `PORT` (3000), `LOG_LEVEL`, `APP_SECRET` (>= 16 chars), `DATABASE_URL`.
- TMS: `TMS_BASE`, `TMS_RATE_LIMIT_PER_MINUTE` (default 24, below TMS 30/min), `TMS_REQUEST_TIMEOUT_MS`, `TMS_WRITE_MAX_ATTEMPTS`.
- NDR feed polling: `TMS_API_KEY` or comma-separated `TMS_POLL_API_KEYS`, `TMS_NDR_POLL_ENABLED` (defaults to true when a key is present), `TMS_NDR_POLL_STATUS` (`open` default; `closed` also supported), `TMS_NDR_POLL_INTERVAL_MS` (60000), `TMS_NDR_POLL_MAX_PAGES` (100).
- Console accounts: `OPS_ADMIN_USERNAME` / `OPS_ADMIN_NAME` / `OPS_PASSWORD`; `OPS_SUPERVISOR_USERNAME` / `OPS_SUPERVISOR_NAME` / `OPS_SUPERVISOR_PASSWORD`; `OPS_AGENT_USERNAME` / `OPS_AGENT_NAME` / `OPS_AGENT_PASSWORD`. Usernames are lower-cased and must be unique.
- Session: `SESSION_SECRET` (>= 16 chars), `COOKIE_SECURE` (`true` behind HTTPS in production), `OPS_SESSION_HOURS`.
- Follow-up timing: `REMINDER_DELAY_MS`, `HANDOFF_DELAY_MS`, `SCHEDULER_INTERVAL_MS`, `RUN_SCHEDULER`.
- Cost model: `OUTBOUND_MESSAGE_COST_INR`, `LLM_COST_PER_1K_TOKENS_INR`.
- LLM semantic interpreter (required for automated replies): `LLM_API_KEY` (empty or `LLM_ENABLED=false` disables automation and fails closed), `LLM_BASE_URL` (default `https://opencode.ai/inference/go/openai/v1`, OpenCode Go), `LLM_MODEL` (default `deepseek-v4.1-flash`; `.env.example` uses `beam-contributor`), `LLM_FALLBACK_MODEL` (optional; tried when the primary errors, times out, or returns invalid output; `.env.example` uses `hy4-flash`), `LLM_TIMEOUT_MS` (4000), `LLM_MIN_CONFIDENCE` (0.7; at least 0.8 for `opt_out`), `LLM_USER_AGENT`, `LLM_ENABLED` (defaults to true when a key is present). Any OpenAI-compatible provider works by overriding base URL and model.
- Delivery reality checks: `REALITY_CHECK_ENABLED` (true), `REALITY_LIVE_ENABLED` (defaults to true when `EXA_API_KEY` is set), `EXA_API_KEY`, `REALITY_TIMEOUT_MS` (3500), `REALITY_CACHE_TTL_MS` (900000). A static India 2026/2027 holiday calendar is checked first; Exa news search adds strike/weather/cyclone checks and is cached per date+city for 15 minutes. Timeouts, errors, missing keys and unknown results fail open.
- Voice follow-up (optional, disabled by default): `VOICE_CALLS_ENABLED`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `VOICE_FOLLOWUP_DELAY_MS` (600000), `VOICE_QUIET_START_HOUR` (21), `VOICE_QUIET_END_HOUR` (9), `VOICE_CALL_COST_INR` (0).
- Eval hooks: `ENABLE_EVAL_HOOKS` (defaults to true outside production; explicitly disabled in tests).

## API overview

Public/customer:

- `GET /api/health` — database readiness.
- `GET /api/chat/:token`, `POST /api/chat/:token/messages` — customer chat by unguessable capability token.

Console:

- `POST /api/auth/login` `{username,password}`; `GET /api/auth/me`; `POST /api/auth/logout`.
- `GET /api/ops/metrics` — role-shaped metrics.
- `GET /api/conversations`, `GET /api/conversations/:id` — role-shaped queue and detail.
- `POST /api/conversations/:id/takeover` `{text}`; `POST /api/conversations/:id/flag` `{flag}`; `POST /api/conversations/:id/release`.
- `GET /api/brands`; `PUT /api/brands/:brand` (admin).
- `POST /api/pilot/load` `{awb,tms_api_key}` (admin; returns `409` when the AWB is already loaded).
- Writes use a 10-minute per-intent lease; a competing worker receives a retry/in-progress result rather than sending a duplicate write.
- The scheduler calls `reconcileDueWriteIntents` on each tick to retry due `unknown`, `failed` (including `PRECHECK_UNAVAILABLE`), `pending`, and stale `in_progress` intents. Recovery never sends a customer message; it updates the conversation status/timeline and moves unresolved failures/conflicts to `needs_ops`. Terminal conversations stop automatic retries (`CONVERSATION_TERMINAL`).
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

- `npm test` runs Vitest suites (12 files, 104 tests): RBAC and data minimisation in `tests/rbac.test.ts`, paginated NDR/poller deduplication in `tests/polling.test.ts`, write-back conflicts/leases/retry backoff in `tests/writeback.test.ts`, background recovery/deduplication in `tests/recovery.test.ts`, greeting recovery in `tests/greeting-recovery.test.ts`, reason-aware multilingual templates in `tests/templates.test.ts`, brand-configured language/tone enforcement in `tests/brand-config.test.ts`, `.env` loading and config parsing in `tests/env.test.ts`, local address extraction across all 55 dataset address cases plus correction and pure-intent cases in `tests/address.test.ts`, LLM-only semantic interpretation/privacy/fail-closed/session semantics in `tests/llm.test.ts` (stub HTTP server; no live LLM key needed), static-calendar/Exa reality checks, cache, fail-open and retry integration in `tests/reality.test.ts`, and Twilio voice/quiet-hour/single-call handoff behaviour in `tests/voice.test.ts`.
- `npm run eval:pilot` evaluates the bundled `pilot/sample_conversations.jsonl` against a simulated TMS (300 conversations). The bundled gold uses fixed `day_offset` values, and the mock TMS correctly rejects Sundays:
  - Monday–Thursday and Sunday: expected 300/300.
  - Friday: expected 250/300 (all 50 `day_offset: 2` rows land on Sunday).
  - Saturday: expected 253/300 (all 47 `day_offset: 1` rows land on Sunday).
  The failures are a dataset-date collision, not a conversation/scheduling regression: the agent correctly refuses Sunday and asks for a valid date. Observed Saturday 2026-12-26 result: 253/300 passed, 47 failed, writes=177, replays=0, rescued=136, rescue rate 0.4533, RTO=26, opted out=15, cost total INR 98.40, cost per rescued INR 0.7235. Override the dataset with `PILOT_DATA_PATH`; a 3-row smoke can be run with a small JSONL subset.
- `npm run smoke:tms` is available for a live sandbox key (`TMS_API_KEY`, optional `SMOKE_AWB`); it performs read-only checks against `/v1/ndr`, `/v1/shipments/{awb}`, and optionally `/v1/pincodes/{pincode}`.

## TMS safety and data handling

- Customer-message interpretation is LLM-only: the configured OpenAI-compatible semantic interpreter classifies every active customer message; the legacy deterministic NLU is not used. Address fields are extracted locally and deterministically before any model call; raw address text is never sent to the LLM. Before any call, a local privacy scrubber extracts line1/landmark/city/pincode, replaces address values with `[address]` and pincode candidates with `[pincode]`, and redacts URLs (`[link]`), e-mails (`[email]`), UPI IDs (`[payment]`), Indian phone numbers (`[phone]`), card/Aadhaar/7+ digit runs and non-year 4–5 digit numbers (`[number]`), alphanumeric identifiers (`[id]`) and customer-name tokens (`[name]`). It bounds recent customer/agent history to the last 8 turns (treated as untrusted data) and never logs raw customer text. The model receives only scrubbed placeholders, is told not to extract address fields, and its output schema contains no address object; address classifications use the local extractor. Responses must be strict JSON validated with Zod and meet confidence thresholds (at least 0.8 for `opt_out`). Missing configuration, provider errors, timeouts and invalid responses fail closed: the conversation moves to `needs_ops`, emits `assistant_unavailable`, sends a localized unavailable reply only if it was not already in `needs_ops`, and makes no TMS write. Empty or low-confidence results take a safe fallback reply. The conversation controller still owns every flow and write.
- Retry reality checks run before a retry is confirmed and again immediately before the TMS write. A static India 2026/2027 holiday calendar is checked first; when live checks are enabled with `EXA_API_KEY`, cached Exa news search checks strike, festival and weather/cyclone disruptions (with city aliases and optional LLM/date hints). A disrupted date clears the pending retry day while keeping the slot and moves the conversation back to date collection; clear or unknown results allow the flow to continue. Missing checker/no API key or failed/unknown checks fail open and never block a retry writing when no disruption is confirmed.
- Customer phone numbers are masked in ops views and logs; customer message text and addresses are not written to server logs. Request logging strips query strings, and unexpected error logs record only the error name.
- TMS requests are rate-limited per key, retried on `429`/`5xx`/network failures, and NDR reads follow `next_page` instead of assuming 50 records is the whole feed. The optional poller creates one conversation per unseen AWB and skips existing AWBs on every run.
- Writes are guarded by idempotency keys, pre-write state checks, state verification/reconciliation, and retry for `429`/`5xx`/network failures.
- Poller, pilot, and manual ingestion deduplicate with a transaction-scoped Postgres advisory lock plus `UPPER(BTRIM(awb))` lookup/insertion, so concurrent workers cannot create two conversations for the same normalized AWB. Eval ingestion bypasses dedupe to support repeat evaluations.
- Write-back intents are claimed atomically with a 10-minute lease and verified before confirmation. Due/stale intents are reconciled by the scheduler without outbound customer messages; failures and conflicts are recorded for ops, and terminal conversations stop retries (`CONVERSATION_TERMINAL`).
- A TMS `409` is reconciled against current shipment state: matching desired state is confirmed, while a genuine conflict is recorded as `conflict` (not `failed`) with the competing next attempt when available. `409` responses are not retried.
- Address updates verify `/v1/pincodes/{pincode}` before writing.
- Write-backs and timeline events record attempts/status codes without exposing secrets to lower-privileged roles.

See [docs/architecture.md](docs/architecture.md) for the state machine, data model, and deployment notes, [docs/discovery.md](docs/discovery.md) for the discovery note, and [docs/research-synthesis.md](docs/research-synthesis.md) for the scenario-by-scenario issue map, market cases, compliance review and prioritized roadmap.
