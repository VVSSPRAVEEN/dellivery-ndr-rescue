# Architecture and operations

## Runtime topology

```
Browser
  ├─ /                 React landing page (Vite build in dist/web)
  ├─ /chat/:token      customer chat (capability URL, no login)
  └─ /ops              ops console (signed HTTP-only session cookie)
        │
        ▼
Fastify API (src/server/app.ts)
  ├─ RBAC/auth (auth.ts, config.ts)
  ├─ conversation service (conversation.ts, understanding.ts, templates.ts)
  ├─ semantic interpreter (llm.ts → OpenAI-compatible / OpenCode Go; required, fail-closed)
  ├─ delivery reality checks (reality.ts → static India 2026/2027 calendar + cached Exa news search)
  ├─ optional Twilio WhatsApp webhook/replies (whatsapp.ts → Programmable Messaging)
  ├─ optional voice follow-up (voice.ts → Twilio Calls API, disabled by default)
  ├─ NDR feed poller (ndr-poller.ts, tms.ts)
  ├─ write-back service (writeback.ts, tms.ts, rate-limit.ts)
  ├─ scheduler: reminders, handoffs, leased write-intent recovery (scheduler.ts)
  └─ Postgres store (store.ts, db.ts, db/schema.sql)
        │
        ▼
TMS sandbox / production API
```

Single-process Node server in production (`dist/server/index.js`), with an optional separate worker entry (`dist/server/worker.js`). Each process can run the scheduler (reminders, handoffs, write-intent recovery, and pending-payment rechecks) and the poller when `TMS_API_KEY` / `TMS_POLL_API_KEYS` are configured. Concurrent pollers and workers are safe: conversation creation is serialized per normalized AWB with a Postgres advisory transaction lock, and write intents are claimed with leases. Postgres holds conversations, messages, timeline events, write intents, brand rules, rate-limit events, and the cost ledger.

## Conversation lifecycle

The service is designed around a small, explicit state machine:

1. **Load** — `NdrPoller` sweeps the paginated TMS NDR feed (`status=open|closed`, 50/page, following `next_page`), deduplicates by AWB, and creates conversations directly from feed records without an N+1 read per AWB. An admin can also call `POST /api/pilot/load` with AWB + TMS API key (returns `409` if that AWB already exists), or evaluation can use the gated hooks (eval intentionally bypasses dedupe for repeat runs). Poller/pilot ingestion calls `Store.createConversationIfAbsent`: a transaction takes `pg_advisory_xact_lock(hashtextextended('awb-ingest:' || normalizedAwb, 0))`, checks `UPPER(BTRIM(awb))`, and inserts only if absent. Each newly created conversation caches brand config, picks a supported language, stores an encrypted TMS key, sends a failure-reason-aware greeting, and sets a reminder due time; duplicate ingestion returns the existing conversation without a second greeting, cost entry, or timeline event.
2. **Greet** — customer opens `/chat/:token`; initial greeting is already a message row.
3. **Collect intent** — the configured LLM semantic interpreter classifies every active customer message into an intent (`reattempt`, `address`, `prepaid`, `rto`, `opt_out`, `abuse`, `redirect`, `no_promise`, `affirmative`, `negative`, or `unknown`) and extracts language, retry date/slot, and optional disruption hints. Address fields are extracted locally and deterministically by `extractAddressDetails()` before any model call, never by the LLM. Missing slots are collected one at a time; the customer must explicitly confirm before any write. If the interpreter is unconfigured, errors, or returns invalid output, the conversation fails closed to `needs_ops` with no TMS write. There is no deterministic NLU path for intent classification (see below).
4. **Write** — `Writeback.execute` creates/reuses an idempotent intent keyed by AWB + action + canonical payload. It claims the intent with a 10-minute lease (`claimWriteIntent` uses `state='in_progress'` and `next_retry_at = NOW() + lease`), so a competing worker gets an in-progress/retry-scheduled result instead of sending a duplicate write. It pre-checks TMS state, validates pincodes for address updates, writes with `Idempotency-Key`, verifies response/state, and reconciles unknown outcomes by re-reading the shipment. A `409` response is not retried; the intent reconciles the desired state and confirms if already applied, otherwise records a `conflict` with the competing next attempt when available. Unverified, failed-with-retry, and precheck-unavailable writes schedule exponential backoff (30 seconds doubling, capped at 15 minutes).
5. **Verify, close, and recover** — only a verified state marks the conversation `rescued` (or `rto` / `opted_out` / `closed`). Unverified writes stay in `unknown` / retryable states. Every scheduler tick calls `ConversationService.reconcileDueWriteIntents`, which re-executes due `unknown`/`failed`/`pending` intents and stale `in_progress` leases. Recovery holds the conversation lock, updates status/timeline, sends no customer message, moves failed/conflicting recovery to `needs_ops`, and skips terminal conversations (`CONVERSATION_TERMINAL`). Terminal conversations are locked for ops actions. The same tick calls `reconcileDuePaymentRechecks` for pending prepaid payments (see "Prepaid payment safety" below).
6. **Ops support** — a customer asking for a human or a failed automation hands off to `needs_ops`; an agent can reply/take over, flag/unflag, or release back to automation. All actions add timeline events with actor + actor role.
7. **Follow-up** — the scheduler sends one reminder to non-responders, escalates to ops after a handoff delay, optionally places one voice follow-up when enabled, reconciles due write intents, and rechecks due pending payments; all timings/config are configurable. See "Optional voice follow-up" below.

Statuses: `open`, `payment_pending`, `needs_ops`, `rescued`, `rto`, `opted_out`, `closed`. Terminal outcomes are locked from ops mutation.

## Prepaid payment safety

Prepaid conversion is a payment workflow, not a normal retryable write. `src/shared/domain.ts` normalizes TMS payment values by trimming, uppercasing, and replacing whitespace/hyphens with underscores; only exact `COD`, `PREPAID`, and `PREPAID_PENDING` are recognized, and everything else becomes `unknown`.

- **COD-only eligibility** — the stored conversation must be eligible for COD, and an independent TMS GET must verify its shipment is COD-only before an offer is made or a prepaid write is attempted.
- **One POST, never replayed** — the prepaid intent is sent once with an idempotency key and `retryable=false`, so `429`/`5xx`/network failures are not automatically re-POSTed. A `409` against an existing prepaid intent is reconciled only with GET.
- **Exact confirmation only** — only a TMS response or GET proving exact `PREPAID` marks prepaid verified and moves the conversation to `rescued`, recording confirmation source (`tms_write_response`, `tms_get_reconciliation`, or `idempotent_replay`) and timestamps. `payment-link` delivery, HTTP 2xx alone, `PREPAID_PENDING`, `COD`, blank, and `unknown` never rescue.
- **Pending lifecycle** — `PREPAID_PENDING` persists the payment link, marks the conversation and intent `payment_pending`, clears reminder/handoff timers, sends a pending reply (with the TMS link when supplied) once, and schedules `payment_next_check_at = now + PAYMENT_RECHECK_DELAY_MS` (default 300 s). A customer message during pending triggers an immediate GET-only check; other message handling continues to be classified so opt-out/abuse still work. Abandoned/stale `pending` prepaid intents are reclaimed once instead of remaining stuck `in_progress`. Abuse, opt-out, and interpreter unavailability fail any pending prepaid intent, move the conversation to terminal/`needs_ops`, and clear the recheck schedule.
- **Scheduler recheck** — `reconcileDuePaymentRechecks(now)` reads due conversations with GET only. Exact `PREPAID` confirms conversation and matching pending intents, updates `lastMessageAt`, records outbound-message cost, sends one localized confirmation reply, and leaves no pending retry. Still-pending results schedule another check; repeated recovery is idempotent for the pending reply, while a link that became available later is still delivered. Failed, missing, COD, unknown, or ambiguous results fail closed to `needs_ops`, fail the pending prepaid intent, and stop rechecking with no further prepaid POST. Terminal conversations are never checked.
- **Operator/phishing boundary** — payment links are stored/server-resolved for the customer reply, never sent to the LLM (privacy scrubber replaces URLs with `[link]`), and raw URLs are redacted to `[link]` in operator message previews, operator message bodies and intent diagnostics; operator intent views expose only `paymentLinkPresent` and treat empty/whitespace links as absent. Operator views and APIs mask customer phone numbers. Authorized operators still see customer name and delivery address because they need them to resolve NDRs; these fields are never sent to the LLM or written to server logs.

## LLM semantic interpreter

`src/server/llm.ts` is the sole semantic/NLU layer for active customer messages. `src/server/index.ts` and `src/server/worker.ts` build it with `buildSemanticInterpreter(config)` and pass it to `ConversationService`; the eval harness requires a configured interpreter, and tests inject deterministic stubs or a stub HTTP server. If `LLM_ENABLED=false` or `LLM_API_KEY` is empty, the interpreter is absent and the service fails closed rather than falling back to local keyword rules.

- **Contract** — `SemanticInterpreter.interpret(input)` returns `classified` with an `LlmInterpretation`, `skipped` with a reason (`unconfigured`, `empty_message`, `low_confidence`, `invalid_response`), or `error` with an error name/HTTP status. Inputs carry `conversationId`, scrubbed customer text, IST `todayIso`, current/allowed languages, pending action/stage, a redacted `pendingContext`, customer name for scrubbing, and bounded recent messages.
- **Provider** — any OpenAI-compatible `POST {LLM_BASE_URL}/chat/completions` endpoint. Defaults target OpenCode Go (`https://opencode.ai/inference/go/openai/v1`, model `deepseek-v4.1-flash`). Requests use `temperature: 0`, `stream: false`, `response_format: { type: "json_object" }`, `Authorization: Bearer <LLM_API_KEY>`, `User-Agent`, and `x-opencode-session: <conversation id>`; `LLM_TIMEOUT_MS` aborts slow requests. `LLM_FALLBACK_MODEL` wraps the primary in `FallbackSemanticInterpreter`, which retries the same input only when the primary returns `error` or `invalid_response` — not for `low_confidence`, `empty_message`, `unconfigured`, or a valid classification. GitHub Models is retired (July 30, 2026) and is not used.
- **Privacy** — `scrubForLlm()` runs `extractAddressDetails()` on the raw message before any redaction, using the customer name and whether an address update is pending. It replaces extracted line1 parts, landmark and city with `[address]`; labelled, spaced, six-digit and pending 4–7 digit pincodes become `[pincode]` (other 5-digit and non-year 4-digit numbers become `[number]`); URLs become `[link]`, e-mails `[email]`, UPI IDs `[payment]`, Indian phone numbers `[phone]`, card/Aadhaar/7+ digit runs `[number]`, alphanumeric IDs `[id]`, and customer-name tokens or explicit name introductions `[name]`. Years 1900–2099 are preserved. The LLM receives only these placeholders: raw address, pincode, name, phone or other PII never goes to the provider. Recent customer/agent turns (last 8) are scrubbed with the same function and clipped to 500 characters each and labelled untrusted history in the prompt. Raw customer text is never logged; timeline details carry only outcome/model/token/cost and non-PII fields.
- **Prompt and validation** — the system prompt carries the IST date/weekday, bookable dates (today through +3 days), current and allowed languages, pending action/stage, non-sensitive pending context (retry offset/slot or address field flags/missing fields, never raw address values), scrubbed history, and the intent rubric. It tells the model that `[address]` and `[pincode]` are redacted evidence of address details and that it must not extract or return address fields. Customer text and history are untrusted data and prompt-injection instructions are explicitly ignored. Output is parsed as JSON and validated with Zod/field validators: `intent` in {reattempt, address, prepaid, rto, opt_out, abuse, redirect, no_promise, affirmative, negative, unknown}, `confidence` in [0,1], optional `language` in {en, hi, hinglish, ta}, optional `dateIso` (must be a valid ISO date), `rangeOutOfRange` boolean, `slot` in {morning, afternoon, evening}, and optional `disruptions` array (`kind` in {holiday, festival, strike, weather, other}, `dateIso`, `city`). There is no address field in the model schema; when the intent is `address`, the controller uses `extractAddressDetails()` locally and ignores any address-like keys a model might return. Malformed JSON, missing required fields, invalid dates/types or unrecognised enums are `invalid_response`; a valid classification below `LLM_MIN_CONFIDENCE` (default 0.7) is `low_confidence`. The opt-out threshold is `max(LLM_MIN_CONFIDENCE, 0.8)`. Invalid 4–7 digit pincode candidates are preserved locally so the controller can ask for a correction rather than silently discarding them.
- **Control boundary and fail-closed behaviour** — the interpreter returns only a structured `MessageClassification` (`reattempt`, `address`, `prepaid`, `rto`, `opt_out`, `abuse`, `redirect`, `no_promise`, `affirmative`, `negative`, or `unknown`); `#processFlow` owns replies, confirmation, validation, idempotency and TMS writes. `error`, `unconfigured`, and `invalid_response` fail closed: the conversation moves to `needs_ops`, emits `assistant_unavailable`, sends a localized unavailable reply only when it was not already `needs_ops` (then no duplicate reply), clears reminder/handoff timers and performs no TMS write. `empty_message` and `low_confidence` take the safe fallback reply without a write. `opt_out` and `abuse` are handled before the already-`needs_ops` short-circuit, so those terminal customer intents still close/reply safely. Empty/whitespace text short-circuits before any provider call.
- **Language and history** — the interpreter's detected language is mapped through `languageForTurn(baseLanguage, detected, brand.languages)`; a disallowed language keeps the conversation's current language. `listMessages(conversationId, 500)` is filtered to customer/agent turns and capped to the last 8; the latest customer message is sent separately as untrusted user content.
- **Observability and cost** — each interpreting attempt adds an `llm_interpretation` timeline event: `classified` (intent, confidence, language, day offset, slot, model, tokens, cost, disruption kinds), `skipped` (reason and optional scrub/validation reasons), or `error` (error name, HTTP status). Classified results also add an `llm_inference` cost-ledger entry at `LLM_COST_PER_1K_TOKENS_INR`. No customer text or address values go into these events.

## Delivery reality checks

`src/server/reality.ts` implements `RealityChecker` and `buildRealityChecker(config)`. `index.ts` and `worker.ts` pass it to `ConversationService`; it is called only for retry flows.

- **Static calendar** — an India 2026/2027 holiday/festival map is checked first (Republic Day, Holi, Eid, Ram Navami, Mahavir Jayanti, Good Friday, Buddha Purnima, Muharram, Independence Day, Milad-un-Nabi, Janmashtami, Gandhi Jayanti, Dussehra/Diwali, Guru Nanak Jayanti, Christmas). A hit returns `disrupted` with source `calendar` and the festival label.
- **Live Exa search** — when `EXA_API_KEY` is set and `REALITY_LIVE_ENABLED` is true (default when a key exists), the checker POSTs to `https://api.exa.ai/search` with header `x-api-key`, `type: "auto"`, `numResults: 5`, `startPublishedDate` 21 days before now, `contents: { highlights: true }`, and a query built from the ISO date, city (with aliases such as Bengaluru/Bangalore, Mumbai/Bombay, Delhi/NCR, Gurugram/Gurgaon), disruption keywords and any LLM `DisruptionHint`s. It validates the response shape, matches date/city-specific keywords and returns `disrupted` (source `exa`, kind and label) or `clear` (source `exa`). Verdicts are cached in memory by `${dateIso}|${city}` for `REALITY_CACHE_TTL_MS` (default 15 minutes); failures are not cached.
- **Fail-open and disabled paths** — `REALITY_CHECK_ENABLED=false` returns `clear/none`; a missing API key or city returns `unknown/none`; no matching live evidence returns `clear/exa`; timeouts (`REALITY_TIMEOUT_MS`, default 3.5s), HTTP/network errors, malformed responses or thrown checkers return `unknown/none`. Only `disrupted` blocks a retry; `clear` and `unknown` allow the flow to proceed.
- **Conversation integration** — after a retry date/slot advances to `confirming`, `#advanceRetryWithReality` calls the checker; a `disrupted` verdict emits `delivery_reality_checked`, sends a localized `retry_reality` reply, clears the pending retry `dayOffset`, and preserves the chosen `slot` while returning to `collecting`. A clear or unknown verdict emits the same timeline event (when a checker exists) and continues. `#executeRetry` re-checks immediately before `Writeback.execute` so a disruption appearing after confirmation still blocks the write; clear/unknown results prepend `delivery_reality_checked` to every subsequent execution outcome (success, failed, conflict, unknown). If no checker is wired (tests/legacy constructor use), no reality events or calls occur. A throwing checker is caught as `unknown/none` and fails open. Hints use the latest LLM interpretation and the conversation's stored `addressCity` as the city signal.

## Optional voice follow-up

`src/server/voice.ts` provides a Twilio outbound-call adapter for the optional bonus path. It is off unless `VOICE_CALLS_ENABLED=true` and `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and a public HTTPS origin (`PUBLIC_BASE_URL`, falling back to `RENDER_EXTERNAL_URL`) are set. `buildVoiceCaller(config)` returns `null` otherwise, so the default mandatory flow remains "one reminder, then ops handoff".

- **Trigger** — `ConversationService.escalateHandoffIfDue` only considers voice after the reminder was sent, the handoff is due, the customer has not replied since the reminder, and `voice_called_at` is still null.
- **Skip rules** — invalid Indian mobile numbers and quiet hours (`VOICE_QUIET_START_HOUR` to `VOICE_QUIET_END_HOUR`, default 21:00–09:00 IST) skip the call and hand off to ops immediately. A Twilio failure also hands off immediately (`voice_failed`). The timeline records `voice_call_skipped` or `voice_call_failed` with no PII beyond the reason/code.
- **Single call** — a successful `initiated` result writes `voice_called_at` (database column on `conversations`), adds a `voice_call` timeline event, records `VOICE_CALL_COST_INR` if non-zero, and moves `handoff_due_at` by `VOICE_FOLLOWUP_DELAY_MS` (default 10 minutes). If still unanswered at the next due tick, handoff uses reason `no_response_after_voice_followup` and never redials; a post-reminder customer reply, opt-out, takeover or terminal state blocks the call path.
- **TwiML** — `buildVoiceTwiml(language, text)` produces XML-escaped `<Response><Say ...>...</Say><Hangup/></Response>` using `en-IN` + `Google.en-IN-Standard-A`, `hi-IN` + `Google.hi-IN-Standard-A` (also used for Hinglish), or `ta-IN` + `Google.ta-IN-Standard-C`. `renderVoiceReminder` is a short prompt directing the customer back to chat and makes no offer/refund/discount promise.
- **Twilio request and callback** — `TwilioVoiceCaller` calls `POST {apiBaseUrl}/2010-04-01/Accounts/{AccountSid}/Calls.json` with Basic Auth and form fields `To`, `From`, and `Url`; no inline `Twiml` is sent because Twilio trial accounts reject it. `Url` points to `/api/voice/twiml` with an HMAC-SHA256 token over `{language, text, expiry}`; tokens expire after 15 minutes and are verified with a timing-safe comparison before returning XML. Failures return `TWILIO_HTTP_<status>`, `TWILIO_TIMEOUT`, or `TWILIO_NETWORK_ERROR`; an unexpected thrown caller is recorded as `VOICE_CALLER_ERROR`.
- **Evidence and gaps** — `tests/voice.test.ts` covers normalization, TwiML, token signing/expiry, the public callback route, quiet hours, credentials, URL-mode Twilio request/error handling, single-call handoff, skip cases and voice-disabled fallback. Trial calls confirmed Twilio accepts URL-mode callbacks; production still needs an upgraded Twilio account for unverified customers, separate call opt-in, TRAI/DND classification review, status callbacks, and real per-call cost accounting. The current implementation has no call recording or transcript.

## Optional Twilio WhatsApp chat

`src/server/whatsapp.ts` implements inbound webhook verification/parsing, TwiML replies, an idempotency claim, and a Twilio Messages REST sender. WhatsApp is off when `WHATSAPP_ENABLED=false` or no valid `TWILIO_WHATSAPP_FROM` is configured; it defaults on when a `whatsapp:+...` sender is set. It requires `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, a sender, and an HTTPS `PUBLIC_BASE_URL` (or `RENDER_EXTERNAL_URL`).

- **Webhook** — `POST /api/whatsapp/inbound` consumes `application/x-www-form-urlencoded`, verifies `X-Twilio-Signature` with HMAC-SHA1 over the full configured URL plus sorted form parameters using a timing-safe comparison, and returns `403` before parsing when invalid. Valid JSON is never accepted for this route.
- **Routing and privacy** — only Indian mobile senders are normalized (`whatsapp:+91...`, local 10-digit, `0`-prefixed, or `91`-prefixed). The store finds the latest active (`open`, `payment_pending`, `needs_ops`) conversation with the same last 10 phone digits, preferring the most recently updated. The body then goes through `ConversationService.receiveMessage`, preserving the LLM-only, PII-scrubbed, fail-closed pipeline used by web chat. Media-only (`NumMedia > 0`), blank, malformed, or >4000-character messages are acknowledged with an empty response and never reach the LLM. Unmatched valid numbers receive a generic prompt with no order or customer data.
- **Idempotency** — `whatsapp_inbound_messages` keys on Twilio `MessageSid`. A claim is taken before processing; a duplicate `MessageSid` returns empty TwiML without re-running the agent. A conversation-step failure deletes the in-progress claim so a Twilio retry can process again. Claims older than five minutes are stale-reclaimable. `whatsapp_threads` maps the normalized phone to the conversation so ops replies can be delivered.
- **Replies and delivery** — agent replies are XML-escaped TwiML `<Message>` parts capped at 1500 Unicode code points; long replies split at whitespace. Ops takeover replies are sent to a phone with an existing `whatsapp_threads` row, and scheduled reminders are sent to the conversation's customer phone, via `POST {apiBaseUrl}/2010-04-01/Accounts/{AccountSid}/Messages.json` (Basic Auth, form `From`, `To`, `Body`; 8s timeout, no secrets/PII logged). Delivery success/failure appends `whatsapp_reply_sent` / `whatsapp_reply_failed` or `reminder_delivered` / `reminder_failed` timeline events with only sanitized codes and counts, never message bodies. Ops and reminder sends split at 1500 code points too.
- **Evidence and gaps** — `tests/whatsapp.test.ts` covers signature verification/tampering, Indian number and sender normalization, config gating, inbound parsing and media rejection, escaped/split TwiML, REST form requests, HTTP failures, invalid recipients, webhook route deduplication, unmatched phones, failure release/retry and disabled-channel 503; `tests/reminder.test.ts` covers scheduled reminder send, duplicate prevention and sanitized failure recording. Production still requires a provisioned Twilio WhatsApp sender/Sandbox, a stable HTTPS origin, and approved templates for proactive messages outside WhatsApp's 24-hour session window. `TWILIO_WHATSAPP_TEMPLATE_SID` is reserved but no proactive template send is implemented. Inbound/outbound delivery status callbacks, per-message WhatsApp pricing, opt-in/opt-out evidence beyond chat STOP handling, and BSP compliance are still deployment work.

## Pilot data and source analysis

Sources inspected: `pilot/client_brief.md`, `pilot/kickoff_transcript.md`, `pilot/README.md`, the 2,000-row `ndr_events.jsonl`, the 300-row `sample_conversations.jsonl`, and the TMS sandbox docs at `https://d2fx6o52qv8n2b.cloudfront.net/`.

- **NDR feed profile**: 2,000 unique AWBs/NDR ids, 10 brands, 10 cities, 790 pincodes, all COD, attempt number 1 or 2, attempted times spanning five days. Reason codes: `CUSTOMER_NOT_REACHABLE` 757, `ADDRESS_ISSUE` 462, `FUTURE_DELIVERY_REQUESTED` 270, `CUSTOMER_REFUSED` 266, `COD_NOT_READY` 245. Courier remarks include phone off, cash not ready, refused/not ordered, asked to come later, and house/landmark/pincode problems. Preferred language is `hi` 675, null 613, `en` 452, `ta` 260.
- **Conversation eval profile**: 300 rows; languages `en` 94, `hinglish` 88, `hi` 69, `ta` 49; 5 brands. Gold actions: reattempt 97, address update 55, prepaid 31, RTO 26, no reply 21, polite close 20, redirect 18, no-promise 17, opt-out 15. Turns are at most 3: 21 no-reply, 70 one-turn, 198 two-turn, 11 three-turn conversations. Eleven address cases initially give a 5-digit pincode and then correct it to 6 digits; landmarks include SBI ATM, Reliance Fresh, Hanuman temple and Government school.
- **TMS API profile**: `GET /v1/ndr?status=open|closed&page=1&per_page=50` with `next_page: null` at the end; `?awb=` for a single shipment; `30 requests/min per key` with `429 + Retry-After`; flaky 5xx; `Idempotency-Key` on writes; re-attempt dates today to 3 days ahead (IST, no Sunday); pincode serviceability endpoint.
- **Solution mapping**:
  - Paginated feed ingestion must poll because the brief says webhooks drop events and the feed is 40 pages → `NdrPoller` + `TmsClient.iterNdrPages` with single-flight runs and AWB deduplication.
  - Reason codes drive five localized opening variants in `templates.ts`; generic fallback remains for unknown reasons.
  - The LLM semantic interpreter and the local address extractor handle the 140 unique customer turns, mixed-script turns, invalid-to-valid pincode repair, and explicit confirmation before any write; the eval harness requires a configured interpreter.
  - One reminder then ops handoff covers no-reply rows; STOP/OPT_OUT, abuse closure, no-promise, and redirect paths cover the remaining gold behaviours.
  - Default brand rules permit all four languages and four configurable actions; admin updates remain per brand. Allowed actions are checked before each write flow, tone selects the branded greeting prefix, and turn-level language detection is constrained to the brand's configured languages.

## RBAC and data minimisation

Roles are defined in `src/shared/domain.ts` and configured as named accounts in `src/server/config.ts`. `src/server/auth.ts` issues a signed cookie containing only subject, role, and display name; `getOpsSession` re-resolves the account from server configuration, so changing a role or removing an account invalidates stale claims.

Enforcement happens in three layers:

1. **UI** — `OpsPage` reads capabilities from `/api/auth/me`; controls for forbidden actions are not rendered and brand rules open read-only.
2. **Route authorization** — `requireCapability(...)` pre-handlers return `401` / `403` and audit denied attempts.
3. **Response shaping** — `audienceForUser` in `app.ts` feeds `opsDetail` / `opsMetrics` in `views.ts`:
   - `metrics:financial` gates cost totals (`costTotalInr`, `costPerRescuedInr`, `rescuedCostInr`) and the detail `cost` ledger.
   - `writeback:inspect` gates `idempotencyKey` and `payload` on write intents.
   - `conversation:share` gates `chatPath` (the customer chat capability URL).

Why this shape:

- Least privilege: support agents need conversation operations and operational metrics, not unit economics, internal write payloads, or the ability to redistribute customer chat links.
- Server-side minimization follows OWASP's excessive-data-exposure guidance: hiding a field in React is not a control; the API must not serialize it for lower roles.
- Auditability: `auditEvent` logs `actor`, `role`, `action`, and `resource` for login, logout, denied authorization, pilot load, brand update, takeover, flag/unflag, and release. Ops timeline events carry `actor` and `actor_role`.

Limitations: accounts are environment-configured demo/local accounts, not an external identity provider. There is no per-user password hashing, MFA, or account-management UI. Put the service behind TLS and `COOKIE_SECURE=true`, replace all default passwords, and integrate an IdP / SSO before a real deployment.

## Flow metrics

`Store.getMetrics` computes, in a small number of aggregate SQL queries:

- `total`: all conversations.
- `contacted`: `first_contacted_at IS NOT NULL`.
- `engaged`: `last_user_at IS NOT NULL`.
- `rescued`: `status = 'rescued'`.
- `rto`, `optedOut`, `closed`: corresponding terminal statuses.
- `awaitingOps`: `status = 'needs_ops' OR needs_ops = TRUE`.
- `paymentPending`: `status = 'payment_pending'` (awaiting verified TMS payment confirmation, not yet rescued).
- `takeover`: `takeover = TRUE`.
- `reminders`: `reminder_sent_at IS NOT NULL`.
- `voiceCalls`: `voice_called_at IS NOT NULL` (initiated calls only).
- `active`: contacted and not in a terminal status.
- `reachedWithin30Min`: conversations with `first_contacted_at` at or before 1,800 seconds from `COALESCE(ndr_attempted_at, created_at)`.
- `reachWithin30MinRate`: `reachedWithin30Min / total` (all conversations are the denominator, so uncontacted conversations count as misses).
- `outcomes`: rescued conversations grouped by final `outcome_action`.
- `intentStates`: all write intents grouped by state.
- `medianTimeToFirstContactMs`: median of `first_contacted_at - COALESCE(ndr_attempted_at, created_at)`.
- `medianTimeToVerifyMs`: median of `outcome_verified_at - COALESCE(ndr_attempted_at, created_at)` for verified conversations (both differences are clamped at zero).
- Financial fields: total cost ledger, rescued-chat cost, and cost per rescued chat (estimated from configured message/LLM/voice rates, not actual provider invoices).

The UI flow map uses conversation counts for the funnel (`total → contacted → engaged → rescued`) and labels queues separately. Confirmed write-back intents are shown in the footnote because one conversation may perform more than one verified write.

## Deployment

`docker compose up --build` starts `postgres:16-alpine` and the app. The app waits for Postgres, runs idempotent SQL migrations from `db/schema.sql`, backfills legacy `PRECHECK_UNAVAILABLE` failures with `next_retry_at = NOW()`, starts the scheduler, and listens on port 3000. The schema includes `idx_conversations_awb_normalized` on `UPPER(BTRIM(awb))` for dedupe lookup.

If running `dist/server/worker.js` as a separate process, either leave the web process's scheduler enabled (leased write intents and advisory-locked dedupe make overlapping workers safe) or set `RUN_SCHEDULER=false` on the web process for a single scheduled writer. TMS feed polling is single-flight within one process; multiple processes remain safe because of atomic AWB dedupe.

Health check: `GET /api/health` runs `SELECT 1`.

Production checklist:

- Replace `APP_SECRET`, `SESSION_SECRET`, and all default console passwords.
- Set `COOKIE_SECURE=true` behind HTTPS.
- Set `ENABLE_EVAL_HOOKS=true` on the evaluation deployment so automated tests can call the two `/api/eval/...` hooks; keep it false for an unrestricted production launch because those hooks are unauthenticated by design for evaluation harnesses.
- Restrict TMS API keys to the sandbox / tenant required for the deployment. Set `TMS_API_KEY` or `TMS_POLL_API_KEYS` to ingest the feed; keep `TMS_RATE_LIMIT_PER_MINUTE` at or below the TMS limit of 30/minute.
- Back up Postgres (`ndr_pgdata` volume) and monitor write intents in `unknown` / `failed` / `in_progress` states and conversations in `payment_pending`. Due and stale intents and payment rechecks are recovered by the scheduler, but repeated `PRECHECK_UNAVAILABLE`, conflicts, or long-lived pending payments should be investigated; terminal conversations intentionally stop automatic retries. Tune `PAYMENT_RECHECK_DELAY_MS` to the TMS/payment-provider settlement window.
- Set `TMS_NDR_POLL_STATUS=closed` only when intentionally reviewing closed NDRs; normal rescue ingestion uses `open`.
- The LLM semantic interpreter is required for automated replies. Set `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` (and optional `LLM_FALLBACK_MODEL`) and `LLM_COST_PER_1K_TOKENS_INR` for your provider, and keep the key in the platform's secret store. Leaving the key empty or disabling `LLM_ENABLED` fails conversations closed to `needs_ops` rather than running deterministic keyword rules.
- Delivery reality checks run by default against the static India 2026/2027 calendar. Set `EXA_API_KEY` to enable cached live Exa search, or set `REALITY_LIVE_ENABLED=false` to stay calendar-only. Checks fail open on timeouts, errors or unknown results; monitor `delivery_reality_checked` timeline events for disruption frequency.

## Research notes

The access-control model follows established guidance rather than inventing a scheme:

- Microsoft Learn: role assignments should grant the minimum access needed; use built-in roles as a starting point and review assignments regularly. The agent/supervisor/admin split encodes this as capability bundles.
- OWASP Authorization Cheat Sheet: deny by default, enforce authorization server-side, validate every request against the session identity, and avoid relying on client-side checks.
- OWASP WSTG API Testing — Excessive Data Exposure: APIs should return only the fields the caller needs, and sensitive fields should be filtered server-side.
- NIST SP 800-53 Rev. 5: least privilege and audit/accountability controls informed the capability matrix and audit logging.

No benchmark or external source was copied; the implementation is original TypeScript built in this repository.
