# Architecture — Dellivery NDR Rescue

## 1. System at a glance

Dellivery NDR Rescue converts a failed delivery (NDR) into a verified delivery plan. It ingests NDRs from the TMS, talks to the customer in English, Hindi, Hinglish, or Tamil over a web chat and/or Twilio WhatsApp, collects and confirms one outcome (reattempt, address update, prepaid conversion, RTO, opt-out, or polite close), writes it back with idempotency, and only counts a rescue after the TMS state is verified.

```mermaid
flowchart LR
  TMS[TMS sandbox / courier API<br/>paginated NDR feed + shipments] -->|poll pages, 30/min limit| POLLER[NdrPoller<br/>src/server/ndr-poller.ts]
  POLLER --> CONV[ConversationService<br/>src/server/conversation.ts]
  ADMIN[Admin Load NDR<br/>POST /api/pilot/load] --> CONV
  EVAL[Eval hooks<br/>POST /api/eval/conversations] --> CONV
  CONV --> DB[(PostgreSQL<br/>conversations, messages,<br/>timeline_events, write_intents,<br/>cost_entries, brand_configs)]
  CONV --> LLM[Semantic interpreter<br/>src/server/llm.ts<br/>PII-scrubbed, fail-closed]
  CONV --> REALITY[Delivery reality check<br/>calendar + optional Exa<br/>src/server/reality.ts]
  CONV --> WB[Writeback<br/>src/server/writeback.ts]
  WB -->|idempotent writes + verify| TMS
  CUST[Customer<br/>AWB + phone login or /chat/:token] --> APP[Fastify API<br/>src/server/app.ts]
  WA[Twilio WhatsApp webhook<br/>/api/whatsapp/inbound] --> APP
  OPS[Ops console<br/>React SPA /ops] --> APP
  APP --> CONV
  APP --> DB
  SCHED[Scheduler<br/>src/server/scheduler.ts] --> CONV
  SCHED --> DB
  SCHED --> TMS
  SCHED --> WHATSAPP[Twilio WhatsApp sender<br/>src/server/whatsapp.ts]
  SCHED --> VOICE[Optional voice follow-up<br/>src/server/voice.ts]
```

Production runs one Node 22 process (`dist/server/index.js`); `dist/server/worker.js` is an optional separate scheduler/poller worker. Both are safe together because ingestion uses a Postgres advisory lock per normalized AWB and write intents are claimed with a 10-minute lease.

## 2. Repository and code map

| Area | Key files | Responsibility |
|---|---|---|
| Runtime/API | `src/server/index.ts`, `worker.ts`, `app.ts`, `config.ts`, `db.ts`, `env.ts`, `errors.ts` | Boot, env validation, migrations, Fastify routes, health, error mapping |
| Domain/conversation | `src/shared/domain.ts`, `src/server/conversation.ts`, `understanding.ts`, `templates.ts`, `time.ts` | Conversation state machine, intent/slot collection, localized replies, date rules |
| TMS | `src/server/tms.ts`, `ndr-poller.ts`, `rate-limit.ts`, `writeback.ts` | Paginated NDR polling, per-key rate limiting, retries/backoff, idempotent write-back and verification |
| LLM/safety | `src/server/llm.ts`, `reality.ts`, `crypto.ts` | PII-scrubbed semantic interpretation, fail-closed behavior, delivery-reality checks, token encryption/session signing |
| Channels | `src/server/whatsapp.ts`, `voice.ts`, `src/web/ChatPage.tsx`, `CustomerPortal.tsx`, `src/web/api.ts` | Twilio signed webhook + TwiML/replies, optional voice callback, AWB+phone login, secure chat session |
| Persistence | `src/server/store.ts`, `db/schema.sql` | SQL data access, metrics aggregates, audiences, phone login lookup, dedupe/leases |
| Ops console | `src/web/OpsPage.tsx`, `OpsLogin.tsx`, `ConversationList.tsx`, `ConversationDetail.tsx`, `MetricsPanel.tsx`, `RescueFlowMap.tsx`, `BrandRulesPanel.tsx`, `PilotModal.tsx`, `format.ts`, `types.ts`, `styles.css` | Queue, filters, conversation timeline/write-back, takeover/flag/release, metrics, brand rules, phone/AWB visibility |
| Scheduler | `src/server/scheduler.ts` | Reminders, handoffs, write-intent recovery, payment rechecks, optional voice |
| Tests/eval/docs | `tests/*` (16 files, 163 tests), `scripts/eval-pilot.ts`, `scripts/smoke-tms.ts`, `pilot/*`, `docs/*` | Regression tests, 300-conversation eval harness, TMS smoke, discovery/research notes |

## 3. Request and conversation flow

1. **Ingest** — `NdrPoller` sweeps `GET /v1/ndr?status=open&page=...&per_page=50` following `next_page`, deduplicates by normalized AWB, and calls `ConversationService.createFromNdr`. Admins can load one AWB with `POST /api/pilot/load`; eval hooks call the same service with `source: "eval"` (no dedupe, for repeat evaluations). Poller runs are capped by `TMS_NDR_POLL_MAX_CONVERSATIONS` (default `8`; `0` = unlimited) so the demo does not fill with 2,000 seed rows.
2. **Greeting** — `createFromNdr` stores the chosen language, generates a reason-aware greeting (failure reason, brand tone, language), adds the initial timeline/cost entries, and sets `reminder_due_at`.
3. **Customer channel** — Customer signs in at `/chat` with **AWB as ID** + **registered phone as password** (`POST /api/chat/login`), or opens an ops-shared `/chat/:token` capability link. Web messages and inbound WhatsApp messages both call `ConversationService.receiveMessage(..., channel)`; the channel is saved in `messages.meta.channel` (`web` / `whatsapp` / `ops_console`) and displayed as a label.
4. **Interpret** — `llm.ts` calls an OpenAI-compatible model with PII-scrubbed text and bounded history, returning strict JSON validated by Zod. Address fields are extracted locally before any model call and never sent. Missing config/errors/invalid responses fail closed to `needs_ops`, with no TMS write.
5. **Confirm** — Missing date/slot/address details are collected one at a time; the customer must explicitly confirm before a write. Retry dates respect IST, today through +3 days, and never Sunday. Optional reality checks (static India holiday calendar + cached Exa news for strikes/weather) block a disrupted retry.
6. **Write and verify** — `Writeback` creates/reuses an intent keyed by AWB + action + canonical payload, takes a lease, pre-checks TMS state, validates pincode serviceability for address updates, sends `Idempotency-Key`, and reconciles uncertain responses with GET. Only verified TMS state sets `rescued` (or `rto`/`opted_out`/`closed`). Prepaid conversion is sent at most once and only exact `PREPAID` confirms; `PREPAID_PENDING` parks in `payment_pending` with GET-only rechecks.
7. **Follow-up** — `Scheduler` sends one reminder if no reply, hands off to `needs_ops` after the handoff delay, recovers due/unknown write intents, and rechecks pending payments. Optional voice follow-up is single-attempt and quiet-hours gated.
8. **Ops** — `needs_ops` conversations appear in the queue; agents can reply/take over, flag/unflag, or release. Timeline records every event and actor; ops messages carry the signed-in operator’s display name.

Statuses: `open`, `payment_pending`, `needs_ops`, `rescued`, `rto`, `opted_out`, `closed`. Terminal outcomes lock further ops mutation.

## 4. Data model

- **conversations** — `id`, `public_token` (server-generated random capability token), `awb`, encrypted `tms_key_enc`, brand/customer/language, NDR reason/attempt time, payment fields (`payment_mode`, `payment_state`, link/timestamps), address, status/outcome/pending, `needs_ops`, `takeover`, reminder/handoff/voice timestamps, first-contact/last-message/last-user/outcome-verified timestamps, created/updated. Indexed for status, normalized AWB dedupe, reminders/handoffs, payment rechecks, and list ordering.
- **messages** — `conversation_id` FK cascade, `sender` (`customer|agent|ops|system`), `body`, `kind`, JSONB `meta` (`channel`, operator actor fields), `created_at`.
- **timeline_events** — `conversation_id` FK cascade, `event_type`, JSONB `detail` (no raw PII in LLM/WhatsApp/ops event details), `created_at`.
- **write_intents** — one row per idempotent TMS action with `idempotency_key`, payload/response, state (`pending|in_progress|payment_pending|confirmed|failed|conflict|unknown`), attempts, errors, lease/retry timestamps.
- **cost_entries** — per-conversation estimated message/LLM/voice cost in INR.
- **brand_configs** — per-brand display name, tone, allowed actions, languages.
- **tms_rate_events** — sliding-window rate-limit ledger per key hash.
- **whatsapp_threads** — phone → conversation binding for ops replies; **whatsapp_inbound_messages** — `MessageSid` idempotency claim/status.

## 5. Customer login and channel unification

- **Login**: `POST /api/chat/login` validates AWB + phone (last 10 digits against `customer_phone` after removing non-digits), is IP-throttled, and sets an HttpOnly `SameSite=Lax`, `Secure`-in-production cookie containing the conversation’s random `public_token`. `GET /api/chat/me`, `POST /api/chat/me/messages`, and `POST /api/chat/logout` use that cookie. `/chat/:token` remains a capability URL for ops-shared links.
- **Dynamic name**: chat views expose the conversation’s `customerName`; customer chat shows it in the header, and ops detail/list show AWB + full customer phone for all authenticated roles (admin/supervisor/agent) so the demo customer login can be tested. Public views and logs do not expose phone numbers.
- **Unification**: WhatsApp inbound is matched by last 10 phone digits to the latest active conversation (`open`, `payment_pending`, `needs_ops`), bound in `whatsapp_threads`, deduplicated by `MessageSid`, and sent through the same `receiveMessage` pipeline. `messages.meta.channel` distinguishes `whatsapp`, `web`, and `ops_console`; Twilio sandbox `join ...` commands are acknowledged but not stored or sent to the LLM. Unmatched numbers get a generic prompt with no order details.

## 6. Ops RBAC and data minimization

Three env-configured accounts (`agent`, `supervisor`, `admin`) with server-enforced capabilities in `src/server/app.ts` and response shaping in `views.ts`:

| Capability | Agent | Supervisor | Admin |
|---|---|---|---|
| Read conversations/messages, reply/take over, flag, release | yes | yes | yes |
| View full AWB + phone for customer login | yes | yes | yes |
| Financial metrics / write-back payload diagnostics | no | yes | yes |
| Open/copy customer chat link | no | no | yes |
| Edit brand rules / load NDR | no | no | yes |

Sessions are signed HttpOnly cookies re-validated against configured accounts on every request. Denied actions and login/ops actions are audit-logged; login errors return a generic message.

## 7. Deployment and reliability

- **Runtime**: Render web service (Singapore) from `render.yaml`; Render Postgres `ndr_rescue_ry70`; build `npm ci --include=dev && npm run build`; health check `/api/health` (`SELECT 1`); auto-deploy from `main`.
- **Migrations**: idempotent `db/schema.sql` runs on startup, including legacy backfill for prepaid precheck failures and needed indexes.
- **TMS resilience**: client limit default 24/min (below TMS 30/min), exponential backoff with `Retry-After`, paginated reads, idempotency keys, 10-minute write leases, GET reconciliation for uncertain responses, `409` conflict reconciliation, no blind retries of prepaid writes.
- **LLM/PII**: addresses/URLs/phones/UPI IDs/names/IDs are scrubbed before provider calls; raw customer text is not logged; payment URLs are redacted in ops views; model output fails closed if invalid or unavailable.
- **Eval hooks**: `ENABLE_EVAL_HOOKS=true` exposes exactly `POST /api/eval/conversations {awb,tms_api_key}` and `POST /api/eval/conversations/:id/messages {text}` for automated tests; they are unauthenticated by design for the evaluation deployment and should be disabled outside evaluation.

## 8. Trade-offs

- **Polling vs webhook**: TMS webhooks are documented as lossy; polling the paginated feed is the reliable ingestion path. Trade-off: up to one poll interval of latency and bounded pages per sweep.
- **LLM-only semantics**: no local intent keyword fallback; malformed/unavailable model responses fail closed to ops for safety. Trade-off: an LLM outage pauses automation but never invents a write.
- **One conversation per AWB; phone as customer password**: cheap, realistic demo login without building an OTP provider; trade-off: AWB + registered phone is possession-style verification, not full authentication. Production would add OTP and customer account recovery.
- **Prepaid one-shot**: avoids duplicate prepaid writes on lost responses; trade-off: ambiguous failures go to ops rather than auto-retrying.
- **Demo dataset**: production DB holds 8 curated conversations across all states; polling is capped at 8 so it stays small for video/demo. Raise `TMS_NDR_POLL_MAX_CONVERSATIONS` for a real rollout.
- **Eval hooks and default local accounts**: convenient for evaluation/demo; production checklist requires custom Render secrets, `COOKIE_SECURE=true`, and disabling eval hooks outside evaluation.

## 9. Verification snapshot

- `npm run typecheck`, `npm run build`: clean.
- `npm test`: 16 files, 163 tests passing.
- Live production: `GET /api/health` → `200`, 8 curated conversations; all 8 sample AWB + phone logins return `200` and `GET /api/chat/me` returns the matching conversation; wrong phone → `401`.
- Eval endpoints and paths remain exactly per brief; TMS client handles pagination, rate limiting, retries, idempotency, and verification.
- Detailed component notes: [`docs/architecture.md`](docs/architecture.md); discovery note: [`docs/discovery.md`](docs/discovery.md); research: [`docs/research-synthesis.md`](docs/research-synthesis.md).
