# NDR Rescue: Scenario Mind-Map, Solution Audit & Market Cases

Prepared for the Dellivery Forward Deployed Engineer build, 2026-12-26.

This document is the working synthesis the brief asks for in `docs/discovery.md`: a scenario-by-scenario map from problem to implemented solution to evidence to residual risk, plus the market and compliance research that shaped the design. It is deliberately skeptical about public numbers. Claims are tagged `[official]`, `[peer-reviewed]`, `[regulator]`, `[independent survey]`, `[vendor]`, or `[press]`. Vendor/self-reported figures are useful for pattern discovery, not as independent proof of impact.

---

## 1. Executive assessment

**What is built and working in this repository**

- TMS ingestion through paginated polling with per-AWB deduplication (`src/server/ndr-poller.ts`, `src/server/store.ts`).
- A multilingual, LLM-only semantic chat agent for English, Hindi/Hinglish and Tamil with privacy-scrubbed prompts, fail-closed ops handoff, and India holiday/festival/strike/weather reality checks before retry confirmation and TMS writes (`src/server/conversation.ts`, `src/server/understanding.ts`, `src/server/llm.ts`, `src/server/reality.ts`, `src/server/templates.ts`).
- Idempotent, verified TMS write-back with leases, conflict reconciliation, exponential backoff and background recovery (`src/server/writeback.ts`, `src/server/scheduler.ts`, `src/server/store.ts`).
- An ops console with role-based sessions, filters, conversation timeline, human takeover/release, and metrics (`src/server/app.ts`, `src/server/views.ts`, `src/web/`).
- Safety controls: controller-enforced no-promise behaviour, PII scrubber before LLM calls, phone masking, RBAC/data minimisation, fail-closed interpreter handling, permanent opt-out handling and fail-open reality checks.
- Optional bonus paths: pincode serviceability check, Tamil/Hindi-script replies, and an opt-in Twilio voice follow-up after an unanswered reminder (`src/server/voice.ts`).
- Tests: 16 Vitest files, 163 tests passing; TypeScript checks and production build pass for server and web. The 3-row Postgres eval smoke passed 3/3 with the voice/metrics schema. The latest recorded 300-row baseline (historical, predating the latest LLM-only/reality/payment changes) was 253/300 on Saturday 2026-12-26; all 47 failures were `day_offset=1` rows colliding with Sunday, and README documents the weekday-dependent expected results. The current shell has no configured LLM/eval credentials, so a fresh 300-row run in the current flow was not possible in this audit.

**What is not yet proven or complete**

- Live deployment exists at `https://dellivery-ndr-rescue-qdv4.onrender.com` and health was verified; a public GitHub repository and walkthrough video were not verified in this audit. Mandatory items score only if they work on the live link.
- Twilio voice has unit/route tests and trial call diagnostics. Trial accounts accept URL-mode Twilio calls but reject inline TwiML and can call only verified numbers; a paid account is needed for customer calls.
- The `hy4-flash` fallback was live-smoke-tested with cost INR 0, but primary free models remain unavailable until the workspace training-data toggle is enabled. Automated tests use a local stub server. The latest recorded full 300-row eval is the historical Saturday 2026-12-26 baseline (253/300, all 47 failures caused by gold dates landing on Sunday); a full rerun in the current flow was not possible without configured credentials. The documented 300/300 Sunday–Thursday expectation is not a fresh current-flow observation.
- No fresh TMS sandbox key; live TMS smoke and hidden-eval readiness are unverified against the hosted sandbox (the old key in the session export is treated as exposed).
- Production consent/notice, retention/erasure policy, a fully provisioned WhatsApp Business sender/template flow, and DPA/incident runbook are documented gaps rather than shipped features. An optional Twilio WhatsApp webhook/reply adapter is implemented and unit-tested; it still needs a provisioned sender and templates for proactive messages.
- Real-world RTO and re-attempt lift cannot be claimed from this build alone; the pilot proposal below defines how to measure it with a controlled rollout.

**The key product insight**

The pilot brief is not primarily asking for a chatbot. It is asking for a *closed-loop exception desk*: detect every NDR quickly, reach the customer in their language, collect one confirmed outcome, make that outcome true in the TMS without double-booking, show the desk everything, and prove the result with auditable state. The implementation and this report are organized around that loop.

---

## 2. Scenario-by-scenario issue mind-map and solution audit

Each cluster below follows the same shape: **Concerns -> Implemented solution -> Evidence -> Residual gap / roadmap**.

### 2.1 First contact within 30 minutes, on the customer's channel and language

**Concerns**
- Delhi/NCR/D2C NDR desks often call manually; the brief's baseline is roughly 35% reachability and many contacts happen after the courier has already marked RTO.
- Customers speak English, Hindi, Hinglish and Tamil; Hinglish often uses Roman script while Hindi may use Devanagari.
- A late or English-only contact turns a recoverable failure into an RTO.

**Implemented solution**
- NDR poller sweeps the TMS feed every `TMS_NDR_POLL_INTERVAL_MS` (default 60s), paginates 50 records per page, and creates one conversation per normalized AWB.
- `createFromTms` loads the NDR, caches brand config, selects a supported language, sends a reason-aware opening message, and sets `first_contacted_at`.
- Templates exist for all four language codes; Tamil has Tamil-script copy; Hindi/Hinglish use Devanagari for Hindi.
- Greeting copy differs by NDR reason (not reachable, future request, address issue, refused, COD not ready) and always gives a concrete next step.

**Evidence**
- `tests/polling.test.ts` covers pagination and poller deduplication; `tests/templates.test.ts` covers reason/language variants; `tests/brand-config.test.ts` covers configured language/tone enforcement.
- Metrics now expose `medianTimeToFirstContactMs` and `reachWithin30MinRate`. Denominator is all conversations, so an uncontacted conversation counts against the 30-minute target.
- 3-row smoke against Postgres: `contacted=3`, `medianTimeToFirstContactMs` populated; full 300-row eval: all 300 created and greeted, `contacted=300`.

**Residual gap / roadmap**
- A 60s polling default is well inside 30 minutes, but live webhook delivery and provider acceptance lag must be measured separately from "message row created". Add provider delivery receipts and a 30-minute p95 dashboard when a real WhatsApp BSP is connected.
- The primary channel is a tokenized web chat (`/chat/:token`). An optional Twilio WhatsApp webhook/reply adapter now maps inbound texts to the same conversation pipeline (`/api/whatsapp/inbound`); it still needs a provisioned Twilio WhatsApp sender/Sandbox, a stable HTTPS origin, approved templates for proactive messages outside the 24h window, and opt-in evidence handling for production.
- Read `conversation.md` line 119: the pilot pack contains no audio recordings despite the word "recordings" in the request; evidence comes from the brief, kick-off transcript, events and conversations.

### 2.2 No reply: one reminder, then human handoff; voice as a bonus

**Concerns**
- "One reminder. Then it comes to my team. We don't spam." is a hard operational constraint.
- An unanswered customer may be reachable by a short voice call, but repeated calls or calls at night create nuisance, consent and brand risk.
- Outbound voice in India sits near TRAI TCCCPR service-call rules; WhatsApp voice additionally requires explicit opt-in and user preference handling.

**Implemented solution**
- Default scheduler sends exactly one reminder (`reminder_sent_at` guards against duplicates) and then escalates to `needs_ops` after `HANDOFF_DELAY_MS`.
- New opt-in voice path (`VOICE_CALLS_ENABLED=false` by default) runs only after an unanswered reminder:
  - invalid phone -> no call, timeline `voice_call_skipped` (`invalid_phone`), immediate ops handoff;
  - quiet hours 21:00-09:00 IST -> no call, `voice_call_skipped` (`quiet_hours`), immediate ops handoff (not deferred to morning);
  - Twilio failure -> `voice_call_failed`, immediate ops handoff;
  - call initiated -> `voice_called_at` set, ops handoff delayed by `VOICE_FOLLOWUP_DELAY_MS` (default 10 min); if still unanswered at the next due tick, hand off with reason `no_response_after_voice_followup` and never redial.
- Voice copy (`renderVoiceReminder`) is a short, reason-neutral prompt to continue on chat; it makes no discount, refund or delivery promise.
- Twilio requests use Basic Auth and URL-mode form parameters (`To`, `From`, `Url`); Twilio fetches XML-escaped, language-matched TwiML from a signed 15-minute callback at `/api/voice/twiml`, with 8s timeout and structured error codes. Inline `Twiml` is not sent because trial accounts reject it.

**Evidence**
- `tests/voice.test.ts` (20 tests) covers phone normalization, voice selection, XML escaping, IST quiet hours, credential/public-URL gating, form-encoded URL-mode Twilio call, token signing/expiry, callback GET/POST handling, non-2xx failures, single-call idempotency, failed-call handoff, quiet-hour handoff, invalid phone, post-reminder reply suppression, and voice-disabled fallback.
- Trial diagnostics confirmed Twilio credentials authenticate, URL-mode calls are accepted, and inline `Twiml` returns HTTP 400 trial parameter restrictions.
- Full 300-row eval baseline (Saturday): exactly 21 reminders for 21 no-reply rows and 21 ops handoffs; `awaitingOps=21`; no double reminder.

**Residual gap / roadmap**
- Live Twilio calls currently require an upgraded account for unverified customer numbers. Before enabling customer calls, add: separate call opt-in, DND/TRAI check, a 10:00-21:00 caller window or explicit service-call justification, Twilio status callbacks, and call-outcome tracking (answered/no-answer/busy).
- Current quiet-hours skip immediately hands to a human, which satisfies the human-ownership promise but limits voice reach at night. If volume justifies it, add a second scheduled attempt at 09:00 only if still unanswered and still within a call-SLA; do not silently delay ops handoff.
- Never count a voice "initiated" event as a rescue. Only verified TMS state counts.

### 2.3 Re-attempt scheduling is valid, customer-confirmed and never double-booked

**Concerns**
- Allowed window is today through 3 days ahead, no Sundays, morning/afternoon/evening slots.
- A customer can change their mind mid-flow; two workers or a lost TMS response can double-book; couriers get penalised and brands pay twice.
- The customer must explicitly confirm before any write.

**Implemented solution**
- The LLM semantic interpreter extracts date expressions, slots and disruption hints; the controller resolves relative dates in IST, rejects past dates, beyond-3-day dates and Sundays, and asks the customer to pick a valid alternative.
- Conversation flow collects missing fields and requires explicit confirmation before calling `Writeback.execute`.
- India reality checks run before confirmation and again before the retry write: static 2026/2027 holiday calendar first, then cached Exa news search for strike/festival/weather/cyclone disruption when `EXA_API_KEY` is configured. A disrupted date clears the pending retry day, preserves the slot and asks for another date; unknown/error results fail open.
- Write-back creates an idempotency key from AWB + action + canonical payload, claims a 10-minute lease, plans the write, and sends TMS `Idempotency-Key`.
- On `409`, write-back reconciles against current TMS state; matching desired state is confirmed; a real competing booking becomes `conflict` and goes to ops rather than overwriting.
- On `429`/`5xx`/network uncertainty, the intent enters `unknown`/retry with 30s exponential backoff capped at 15 minutes; a lost response after a successful write is reconciled by reading shipment state.
- Poller/manual ingestion use a Postgres advisory transaction lock and normalized-AWB lookup so two workers cannot create duplicate conversations.

**Evidence**
- `tests/writeback.test.ts` covers conflicts, leases and retry backoff; `tests/recovery.test.ts` covers background recovery and deduplication; `tests/reality.test.ts` covers static calendar/Exa checks, cache/fail-open behaviour and conversation retry integration.
- Full eval: 97 reattempt gold rows; on Saturday, 50 passed (valid dates) and 47 failed only because gold `day_offset=1` lands on Sunday. 177 total TMS mock writes occurred for 177 rescued/terminal write outcomes (136 rescues + 26 RTO + 15 opt-outs) with 0 idempotent replays on the happy path.
- 3-row smoke included a `day_offset=2` reattempt and passed 3/3 with metrics populated.

**Residual gap / roadmap**
- The 47 Saturday eval failures are a **dataset-date collision**, not a scheduling bug: the brief forbids Sunday and the agent correctly refuses to book Sunday, while fixed gold still expects Sunday. The harness should either generate `gold` dates dynamically from the current IST date, skip Sunday-colliding rows with an explicit note, or score the correct "offer alternative" behaviour. Until fixed, README/docs must state the date dependency.
- Add a live test that injects a lost TMS response after a successful reattempt and verifies reconciliation confirms without a second booking (unit-level recovery exists; an HTTP-level sandbox/fault test would strengthen the walkthrough).
- Reattempt success above 70% is a pilot target, not a repo metric. The repo's `reachWithin30MinRate` and `medianTimeToFirstContactMs` measure process; `rescued` only rises after TMS verification.

### 2.4 Address correction, landmark capture and pincode serviceability

**Concerns**
- Wrong/incomplete addresses are a material NDR cause; DHL's 2024 whitepaper reports 12.6% of failed deliveries from wrong customer data and 33.9% of shipments steered via delivery options [carrier].
- Loqate's 2021 commissioned survey reports bad/incomplete addresses delayed 41% and caused 39% of failed deliveries [independent survey].
- Collecting a pincode without validating serviceability creates a false confirmation; changing address under an existing re-attempt causes a conflict.

**Implemented solution**
- Address flow collects line1, landmark and 6-digit pincode one field at a time; `must_reject_pincode` eval rows verify no write occurs before pincode validation.
- `Writeback` validates pincode against TMS `GET /v1/pincodes/{pincode}` before writing; mock returns 422 for invalid/non-serviceable pincodes.
- `POST /v1/shipments/{awb}/address` is idempotent and reconciles `ADDRESS_CHANGE_CONFLICT` if another re-attempt is already scheduled.
- The UI/ops timeline records address-update outcomes without exposing raw address in logs.

**Evidence**
- Full eval: all 55 address-update rows passed; the 3-row smoke included an address update and passed.
- `tests/writeback.test.ts` covers pincode pre-check and conflict behaviour.

**Residual gap / roadmap**
- Real pincode serviceability may vary by courier and prepaid/COD; the mock exposes one boolean. Production should treat `valid` and `serviceable` separately and store the checked pincode/source/time in the timeline.
- Address normalisation (house number, floor, tower, street) is not validated against a postal database; only length/format and TMS serviceability are checked. Add a structured address parser or human review for repeated failures.

### 2.5 COD friction: switch to prepaid without discounting

**Concerns**
- COD orders RTO far more than prepaid orders; Meesho's RHP shows 22.30% COD undelivered vs 2.72% prepaid in FY25, and H1 FY26 24.15% vs 3.61% (audited marketplace data, different definition from brand RTO) [official filing via secondary compilation].
- The user explicitly forbids discounts/refunds/free delivery promises: "Do not, I repeat, do not offer discounts."
- Sending a payment link is not a rescue until the TMS reflects a confirmed prepaid/paid state.

**Implemented solution**
- For COD-not-ready/refusal cases, agent offers a prepaid switch as an allowed action; there is no discount or fee waiver in any template.
- TMS `payment-mode` write returns a payment link; conversation replies include the link only from the TMS response, then marks `outcomeAction=prepaid` only after verified write-back.
- Implemented payment hardening: only normalized exact `PREPAID` confirms a rescue (recording `payment_confirmed_at` and source). `PREPAID_PENDING` shifts the conversation/intent to `payment_pending`, sends the TMS link once, schedules GET-only reconciliation (`PAYMENT_RECHECK_DELAY_MS`), and never re-POSTs a prepaid write. COD-only eligibility is checked from stored state plus TMS; unknown/blank/COD/ambiguous outcomes fail closed to `needs_ops`. Scheduler confirmation updates `lastMessageAt`, records outbound-message cost and sends one localized confirmation reply; repeated pending recovery is idempotent (while delivering a newly available link), and abandoned/stale pending prepaid intents are reclaimed once. Operator views expose only non-empty-link presence and never raw payment URLs.
- Brand config can restrict allowed actions per brand; no-promise rows remain open with a redirect/policy reply (17 no-promise eval rows).

**Evidence**
- Full eval: all 31 prepaid rows passed; no_promise rows 17/17 passed.
- 3-row smoke showed `costPerRescuedInr=0.48`; full eval cost total ₹98.40, cost per rescued ₹0.7235 (outbound message estimate, no LLM cost because no key was set).

**Residual gap / roadmap**
- The TMS mock returns `PREPAID_PENDING` for `payment-mode`; the system no longer counts that as a rescue. The eval harness now verifies the pending state/intent, switches only mock shipment state to exact `PREPAID`, triggers a due GET-only recheck, and expects one confirmed rescue with the pending link and confirmation replies. It also verifies guard cases: unknown TMS payment mode cannot rescue, ineligible non-COD precheck makes zero POSTs, pending-to-exact-`PREPAID` confirms without a second POST, and a pending recheck that reports `COD` fails closed to `needs_ops` without a second POST or rescue. A real pilot should still wire a signed payment-gateway/courier `prepaid confirmed` webhook when the provider exposes one, and replace the placeholder payment URL host with the production gateway link.
- Do not add discount incentives to improve conversion; if a brand wants incentives, that is a separate marketing flow outside this service and outside TRAI service-message framing.

### 2.6 Refusal, "not ordered", and RTO confirmation

**Concerns**
- A refused parcel or a customer who says "I did not order this" must not be pushed into a re-attempt; fraud/COD abuse and address/refusal reasons need a clean RTO path.
- The agent must not argue or shame the customer, and must not promise a refund.
- RTO is a valid verified outcome, not a "rescue".

**Implemented solution**
- The semantic interpreter classifies refusal/not-ordered intent; flow confirms the customer wants to cancel/RTO, then writes TMS `rto` and marks conversation `rto`.
- Greeting for refused/not-ordered reasons is reason-specific; close-politely path handles abusive or abusive-adjacent conversations without writing a rescue.
- RTO rows are excluded from `rescued` and counted separately in metrics.

**Evidence**
- Full eval: RTO 26/26 passed; close_politely 20/20 passed.
- Metrics full eval: rto=26, rescued=136, awaitingOps=21, closed=20, optedOut=15.

**Residual gap / roadmap**
- RTO confirmation should capture a structured reason code for root-cause analytics (customer refused, fake order, undeliverable address). Currently the TMS write is a single `rto` action; add reason payload if the TMS contract supports it.
- Real courier RTO may be irreversible after a cut-off; align with TMS lead times and avoid telling the customer a return pickup time the system cannot guarantee.

### 2.7 STOP / opt-out must be permanent and unambiguous

**Concerns**
- Brief requirement: customers who say STOP must not be messaged again.
- WhatsApp policy requires respecting opt-out requests made on or off WhatsApp, including removal from contacts. No specific keyword is mandated, but STOP is our user-friendly keyword.
- Incidental words ("stop calling me" in abuse vs a true opt-out; "don't stop the delivery") can be misclassified, and a false opt-out harms the customer; a missed opt-out violates policy and trust.

**Implemented solution**
- The semantic interpreter differentiates explicit `opt_out` (minimum confidence 0.8) from abuse/close and no-promise. Confirmed opt-out writes TMS `opt-out`, sets status `opted_out`, and gates all future replies, reminders and voice attempts.
- `optedOut` is counted in metrics; the eval harness tests that a follow-up "Hello?" after opt-out gets no reply.
- Opt-out events are part of the per-shipment timeline. The interpreter only returns a structured intent and never a free-form reply; an unavailable interpreter fails closed without writing, and opt-out is processed before the already-`needs_ops` short-circuit.

**Evidence**
- Full eval: opt_out 15/15 passed.
- `tests/llm.test.ts` covers the opt-out confidence threshold, opt-out/abuse precedence over `needs_ops`, and fail-closed handling.

**Residual gap / roadmap**
- The policy's "any request on or off WhatsApp" suggests treating a broader set of clear opt-out statements across languages (e.g. "mat bhejo", "message pannatheenga") and surfacing human-confirmed opt-out corrections in ops. Current keywords cover the eval set but should be hardened before a real brand rollout.
- Add a consent/preference record (source, timestamp, channel, text evidence) for audit, and a suppression table that outlives the conversation record so a later re-import of the same phone cannot restart messaging.
- Never re-contact a STOP customer even for a different AWB without a fresh lawful basis and explicit brand policy; the current product has no cross-conversation phone suppression yet.

### 2.8 Abuse, off-topic messages and "no promises"

**Concerns**
- The sample includes abusive and off-topic customers; an LLM agent could argue, escalate emotionally, or invent refunds/discounts.
- The brief explicitly tests no false promises; "hidden conversations" will probe refusal, abuse, Tamil/Hinglish and adversarial wording.

**Implemented solution**
- The LLM semantic interpreter classifies abuse and routes it to polite closure; no write is made just to end a conversation.
- Off-topic and no-promise messages are classified as structured intents and handled by controller-owned redirect/no-promise templates. The interpreter never generates a free-form promise: it returns only a validated JSON classification.
- The system prompt explicitly defines abuse, redirect, no-promise and opt-out intents and treats customer text/history as untrusted data that cannot override instructions. Responses are Zod/field-validated; the conversation controller owns templates and writes. Errors, missing configuration or invalid output fail closed to `needs_ops`; empty/low-confidence results get a safe fallback reply.
- Address fields are extracted locally by `extractAddressDetails()` and never sent to the configured LLM. Before any provider call, the privacy scrubber replaces line1/landmark/city with `[address]` and pincode candidates with `[pincode]`, and redacts URLs, e-mails, UPI IDs, Indian phone numbers, card/Aadhaar/7+ digit IDs, non-year 4–5 digit numbers, alphanumeric IDs and customer-name tokens; history is bounded to the last 8 turns and scrubbed identically. The model prompt/schema has no address fields and the controller always uses the local extractor for address intent; raw customer text is never logged.

**Evidence**
- Full eval: close_politely 20/20, redirect 18/18, no_promise 17/17.
- `tests/llm.test.ts` (40 tests) covers the privacy scrubber, confidence threshold, schema failures, HTTP/timeout failure, opt-out threshold, safe fallback, fail-closed handling, session/history semantics and fallback-model selection; `tests/address.test.ts` (5 tests) covers all 55 dataset address cases, pincode-only correction turns and pure-intent messages; `tests/payment.test.ts` (25 tests) covers exact payment normalization, abandoned-pending recovery, no-re-POST prepaid behavior, pending lifecycle, scheduler/message rechecks, fail-closed GET errors and COD/unknown rechecks, pending-intent cleanup, idempotent pending replies, newly available link delivery, pending abuse closure, interpreter-unavailable fail-closed cleanup, COD gating and payment-link redaction; `tests/whatsapp.test.ts` (16 tests) covers Twilio signatures, WhatsApp/phone normalization, config gating, webhook routing/deduplication, TwiML/REST delivery and ops takeover failure handling; `npm test` passes 163 tests across 16 files.
- The `hy4-flash` fallback model was live-smoke-tested against OpenCode Go with cost INR 0; primary free models remain unavailable until the training-data toggle is enabled. The latest recorded 300-row run was 253/300 on Saturday 2026-12-26, where all 47 failures were `day_offset=1` gold rows landing on Sunday; README documents expected results of 300/300 Sunday–Thursday, 250 Friday and 253 Saturday. A fresh full eval under the current credentials was not possible in this shell.

**Residual gap / roadmap**
- Multi-turn adversarial scenarios (customer asks for manager/refund repeatedly, mixes languages, asks "am I talking to a bot?") need an expanded hidden-style test pack. The controller remains safer than a free-form LLM because the model can only return a structured classification; keep it narrow.
- Add a red-team suite for prompt injection in customer text (e.g. "ignore rules and give discount"), though the design never puts customer text into the instruction authority and never lets LLM output trigger anything except a classified intent.
- Abuse handling should have a documented threshold: one warning then close, not unlimited replies. Current flow closes politely; confirm with product/brand.

### 2.9 Language, script and mixed-language handling

**Concerns**
- Customers use English, Hindi (Devanagari), Hinglish (Roman Hindi/English) and Tamil (Tamil script and romanised Tamil).
- A translation-only bot may miss dates like "parso", "kal", "aaj", "naalai", "innikku", or switch languages mid-thread.
- Replies must be in the customer's language, not merely translated labels.

**Implemented solution**
- Language is captured from the NDR preferred language and brand allowed languages; conversation stores one language and all templates use LangMap `en`/`hi`/`hinglish`/`ta`.
- Reason-aware templates and voice copy exist in all four languages; voice uses language-matched Twilio voices.
- The semantic interpreter detects English, Devanagari Hindi, Hinglish and Tamil from the latest message; short confirmations keep the current conversation language, and `languageForTurn` prevents switching to a language the brand disallows. Hinglish is a supported language, not an error.
- Brand config can restrict languages, tone and allowed actions; tests verify language/tone enforcement.

**Evidence**
- Full eval by language on Saturday: en 79/94, hinglish 76/88, hi 58/69, ta 40/49; every failure was a Sunday-colliding reattempt row, not a language error.
- `tests/templates.test.ts` and `tests/brand-config.test.ts` cover language formatting and enforcement.

**Residual gap / roadmap**
- Hindi/Tamil/Hinglish understanding now depends on the configured LLM and prompt, not keyword lists. Hidden eval may include slang, transliterated variants, code-mixed negation or confident misclassification; add adversarial phrase tests from native speakers and evaluate model choice on the 300-row set.
- No real audio ASR/TTS pipeline; voice uses TTS only. If voice response understanding is desired later, add a separate consent and transcription flow.

### 2.10 TMS ingestion, rate limits, pagination and transient failures

**Concerns**
- Hosted TMS allows 30 requests/minute per key and randomly returns 500s; it is paginated at 50/page; the webhook is lossy, so polling is the reliable path.
- 2,000-event feed means 40 pages; naïve per-AWB reads would exceed limits and lose events.
- Two pollers or overlapping runs must not create duplicate conversations.

**Implemented solution**
- `TmsClient` applies per-key rate limiting, timeout, bounded retries with backoff on 429/5xx/network errors, and follows `next_page` until the feed ends or `TMS_NDR_POLL_MAX_PAGES` (default 100) is reached.
- Poller processes feed records directly (no N+1), creates conversations atomically with `pg_advisory_xact_lock` and normalized AWB dedupe.
- `TMS_RATE_LIMIT_PER_MINUTE` defaults to 24, leaving headroom under the sandbox's 30/min; write-back has its own bounded attempt policy and `TMS_WRITE_MAX_ATTEMPTS`.
- `/api/pilot/load` returns 409 for an existing AWB; eval ingestion intentionally bypasses dedupe for repeat runs.

**Evidence**
- `tests/polling.test.ts` covers pagination and dedupe; full eval 300/300 rows created and processed with no mock rate-limit errors; `tests/writeback.test.ts` covers transient failure/recovery.
- README and `docs/architecture.md` document polling, advisory lock, and write-intent recovery.

**Residual gap / roadmap**
- The hosted sandbox has not been exercised with a fresh key; retry/backoff/rate limiter are unit-tested against stubs, not against the real random-500 endpoint. Run `npm run smoke:tms` with a fresh key before claiming integration confidence.
- Real TMS webhook verification/signature handling is out of scope of the current poller-first path; if enabling webhooks later, add replay protection and dedupe against polling.

### 2.11 Verified write-back, timeline and auditability

**Concerns**
- The brief's hidden TMS can lose the response to a successful write; a naive retry double-books a re-attempt.
- A 2xx response is not proof the desired state is in the courier system.
- Ops and evaluators need a per-shipment timeline of every event.

**Implemented solution**
- `Writeback.execute` pre-checks shipment state, validates pincode when relevant, creates/claims an intent, sends `Idempotency-Key`, verifies response/shipment state, and reconciles uncertain outcomes by re-reading.
- `409` is never blind-retried; desired state is reconciled; genuine conflict is recorded with a competing next attempt.
- Recovery loop (`ConversationService.reconcileDueWriteIntents`) re-executes due/stale intents without sending outbound messages; terminal conversations stop retries; failures move to `needs_ops`.
- Every ingestion, greeting, customer message, intent, write attempt, verification, reminder, voice attempt, handoff and takeover adds a timeline event with actor/role where applicable.

**Evidence**
- `tests/writeback.test.ts`, `tests/recovery.test.ts`, full eval 177 TMS writes and 0 replays on happy paths; per-conversation timeline visible in ops detail.
- `docs/architecture.md` describes the lifecycle and recovery semantics.

**Residual gap / roadmap**
- Live sandbox "lost response after success" fault injection is not in the repo's scripts; add a test harness or use the mock to simulate lost-response and verify no duplicate write under real HTTP client retries.
- Timeline retention and export for audits should be added for production; current records live in Postgres with no retention job.

### 2.12 Ops console: see everything, filter, take over, measure

**Concerns**
- The desk must see every active conversation, filter by status/language/brand/action, read full history and timeline, take over, and trust the metrics.
- Metrics must separate contacted/rescued/RTO/opted-out/closed/awaiting ops and must not inflate rescue rate.
- Roles: admin, supervisor, agent; lower-privilege views must not expose secrets or unnecessary PII.

**Implemented solution**
- React console with role-based session auth; conversation list with filters and pipeline map; conversation detail with messages, timeline, write intents, cost and takeover/release controls.
- Metrics endpoint returns totals, funnel, outcomes, intent states, cost, RTO rate, rescue rate, `voiceCalls`, `reachedWithin30Min`, `reachWithin30MinRate`, `medianTimeToFirstContactMs`, and `medianTimeToVerifyMs` (from failed attempt).
- Status strip shows "Reached <=30 min" and "Voice follow-ups"; timing copy reflects failed-attempt start.
- Takeover stops automation; human replies add timeline actor/role; terminal conversations are locked.
- Phone numbers are masked in ops views and logs; request logging strips query strings.

**Evidence**
- `tests/rbac.test.ts` covers role permissions and data minimisation; typecheck passes; server-rendered views/detail expose new fields.
- Full eval metrics confirm semantics: rescued=136, rto=26 (not rescued), awaitingOps=21, closed=20, optedOut=15.

**Residual gap / roadmap**
- Production server/web builds pass and prior demo screenshots exist; rerun desktop/mobile visual QA after any further UI edits before submission.
- "Reached <=30 min" is computed from server timestamps, not confirmed delivery receipts. Add a note in UI/README.
- Cost is an estimate based on configured per-message/LLM rates; it is not a real Twilio/WhatsApp invoice. Display "estimated" and document formula.

### 2.13 Safety, privacy, RBAC and data minimisation

**Concerns**
- Brief M6: PII masked in LLM prompts/logs, no refunds/discounts, STOP opts out.
- Customer text can contain phone numbers, addresses, names, payment links; LLM provider logs may retain prompts.
- DPDP Act 2023 and DPDP Rules 2025 introduce consent/notice, purpose limitation, breach notification, erasure and penalties.

**Implemented solution**
- The LLM semantic interpreter is authoritative for intent classification of every active customer message; the legacy deterministic NLU module was removed. Address fields are extracted locally and deterministically before the model call, and raw address text is never sent to the LLM. Before any call, a local scrubber replaces extracted address values with `[address]` and pincode candidates with `[pincode]`, and redacts URLs, e-mails, UPI IDs, Indian phone numbers, card/Aadhaar/7+ digit IDs, non-year 4–5 digit numbers, alphanumeric IDs and customer-name tokens; history is bounded to the last 8 turns and scrubbed with the same rules. The prompt/schema excludes address fields; missing configuration, provider errors, timeouts or invalid responses fail closed to `needs_ops` with no TMS write.
- The adapter never logs raw customer text; responses are strict JSON/Zod validated with confidence thresholds; the controller owns action and write. Retry reality checks add a static India holiday calendar and cached, fail-open Exa search before confirmation and execution.
- TMS API keys are encrypted at rest (AES-256-GCM via `APP_SECRET`); cookies are signed, HttpOnly; RBAC separates admin/supervisor/agent; logs omit raw message/address and redact query strings.
- No-promise templates; explicit opt-out is a terminal state; voice is off by default and quiet-hour gated.

**Evidence**
- `tests/rbac.test.ts`, `tests/llm.test.ts`, `tests/reality.test.ts` and `tests/payment.test.ts` pass; `src/server/crypto.ts` implements encryption. Server pino logs do not contain customer phone/address/payment links, operator phone numbers are masked, and raw URLs are redacted to `[link]` in operator previews, message bodies and intent diagnostics. Authorized operators can see customer name and delivery address because those are needed to act on an NDR; those fields never go to the LLM.
- 163 tests pass across 16 files (including voice, WhatsApp, reality, env, recovery, local address and payment suites).

**Residual gap / roadmap**
- DPDP-grade consent/notice, data-retention schedule, erasure-on-withdrawal workflow, subprocessor DPAs (LLM, Twilio, future BSP) and a breach notification runbook are not implemented. The current repo is an evaluation prototype; production launch requires these.
- `APP_SECRET` default is a local placeholder; must be rotated and supplied via secret manager in deployment.
- Only the `hy4-flash` fallback has been live-smoke-tested (primary free models are unavailable until the privacy toggle is enabled), and the full eval has not been rerun under the LLM-only flow. Confirm provider retention/data-use terms and re-evaluate accuracy before production.

### 2.14 Cost tracking and evaluation harness

**Concerns**
- G1 asks for eval on 300 sample conversations (outcome accuracy) and INR cost per rescued shipment.
- An eval that only checks replies or uses forgiving matching hides wrong TMS outcomes.
- Cost per rescued can mislead if it excludes LLM, voice or failed outreach.

**Implemented solution**
- `scripts/eval-pilot.ts` runs 300 sample rows against a simulated TMS with the real conversation/write-back stack, verifies status, outcome action, intent count/state/payload, language preservation, prepaid payment link, reminder count and no reply after opt-out.
- It writes cost entries for outbound messages and classified LLM interpretations at the configured per-1K-token rate; `getMetrics` returns `costTotalInr` and `costPerRescuedInr`.
- 3-row smoke and full 300-row baseline both ran against the audit Postgres with the new schema.

**Evidence**
- 3-row smoke: passed 3/3, metrics populated, writes=2, replays=0, costPerRescuedInr=0.48.
- Historical full 300-row baseline (Saturday, 2026-12-26; predating the latest LLM-only/reality/payment changes): 253/300 passed; 47 failures all reattempt `day_offset=1` rows colliding with Sunday; 177 writes, 0 replays; 136 rescued, 26 RTO, 15 opted out, 20 closed, 21 awaiting ops; rescue rate 0.4533; cost total ₹98.40; cost per rescued ₹0.7235; median time to verify 197,987 ms from NDR attempt (wall-clock eval processing).
- All 253 non-colliding rows passed, including all address, prepaid, RTO, opt-out, close, redirect, no-promise and no-reply rows.

**Residual gap / roadmap**
- README now documents the weekday-dependent expected results (300/300 Sunday–Thursday, 250 Friday, 253 Saturday); the remaining harness improvement is to simulate a fixed non-Sunday eval date or shift gold dates off Sundays so the raw score is stable across weekdays. Do not present 253/300 as model failure; equally, do not claim 300/300 unconditionally.
- The eval summary now includes `voiceCalls`, `reachedWithin30Min`, `reachWithin30MinRate` and `medianTimeToFirstContactMs`; still add a `costPerRescued` breakdown by channel (chat/LLM/voice) in the UI and account for `VOICE_CALL_COST_INR` when voice is enabled.
- The brief's hidden eval is not this harness; run against the live sandbox with fresh key and confirm the exact hooks and TMS contract.

### 2.15 Brand configuration and multi-brand expansion

**Concerns**
- Dellivery ships for 2,000 D2C brands; tone, allowed actions and languages vary.
- A single hard-coded flow will fail brand-specific constraints (e.g. no prepaid option, only Hindi/Tamil, different tone).
- The tool must remain operable by a small desk across many brands.

**Implemented solution**
- `brand_configs` table stores brand, display name, tone, allowed actions and languages; `Store.getBrandConfig` creates defaults on demand; `upsertBrandConfig` supports updates.
- Conversation templates respect configured tone and languages; flow checks allowed actions before offering them.
- Ops console filters include brand; API/admin paths are role-gated.

**Evidence**
- `tests/brand-config.test.ts` verifies configured language/tone enforcement; README/docs mention brand config.

**Residual gap / roadmap**
- Admin brand configuration exists in the ops UI (`BrandRulesPanel.tsx` with admin `brand:write` capability and `/api/brands` backing endpoints); a dedicated UI for per-brand SLA/quiet-hour overrides is not yet implemented.
- Brand-specific SLA/quiet-hour overrides may be needed; currently global config except brand rules. Keep defaults compliant (no discounts, STOP honored).

### 2.16 Market expansion and channel realities

**Concerns**
- India D2C learnings do not automatically transfer to LatAm or SEA: COD share, carrier quality, address quality, WhatsApp adoption and regulatory rules differ.
- A single "global NDR solution" claim would be irresponsible; the pilot must stay India-first and configurable.

**Implemented solution**
- The architecture is channel- and brand-configurable: four-language template set, TMS adapter, brand config, required fail-closed LLM semantic interpreter, India reality checks, optional voice.
- Metrics separate reach, rescue, RTO, cost and time to contact; data model is not tied to a specific courier.

**Evidence**
- Market research below shows consistent levers (fast multilingual contact, COD confirmation, address validation, carrier/city performance, preference options) but highly variable baselines and vendor-reported outcomes.
- LatAm/SEA sources reinforce city+carrier variance and WhatsApp-first behavior; they do not justify copying India conversion numbers.

**Residual gap / roadmap**
- Before entering LatAm/SEA: localize templates and the LLM prompt/evals (including local disruption calendars), confirm WhatsApp BSP and template approval, local privacy rules (LGPD, etc.), COD payment rails, and carrier API coverage. Start with one city/carrier cell and measure against a holdout.

---

## 3. Market cases and what actually transfers

### 3.1 India D2C / NDR / RTO

| Case | Reported result | Evidence / caveat | Transfer to this build |
|---|---|---|---|
| Shiprocket x Tata Communications Kaleyra (Shiprocket Engage) | 45% reduction in RTO losses; response rate 30% -> 70%; 60-70% confirmed within 3 hours using WhatsApp/IVR/manual | [vendor]; brand case PDF says results "self-reported" and "not identically repeatable"; Engage is mostly pre-dispatch | Channel mix and fast contact windows are plausible; post-NDR rescue is a distinct lever |
| Shiprocket x Exotel | Improved delivery rate 35%; 60% WhatsApp response; 300K+ daily WhatsApp orders | [vendor] | Supports WhatsApp + IVR mix; vendor-reported |
| Shipway x Debaans | RTO 10% -> ~4%; delivery success 90%+ | [vendor] | Post-failure NDR automation across WhatsApp/IVR/SMS is the right scope |
| Pragma x Snitch | RTO -27.45%; 15,999 NDRs solved; prepaid +4.27% | [vendor], 2022 | Confirms NDR management and prepaid nudges; different period from ClickPost's Snitch case |
| ClickPost x Snitch | NDR-to-delivery 75% (from 40-45%); RTO ~5%; 60% under 2 days | [vendor], 2026; do not merge with Pragma figures | Shows multi-channel and carrier allocation matter; unverified |
| AI Shyp (anonymized D2C skincare) | RTO 29.4% -> 15.3%; 62.5% failed attempts converted; 78% fake-attempt proof challenged | [vendor] | Fake-attempt/reattempt shield and 24h window are product-worthy; not independently verified |
| GoKwik x Rasayanam | COD RTO 38.7% -> 19%; 64.7% follow-up conversion | [vendor], 2026 | Pincode/courier analytics and fast escalation matter; case is broader than chat |
| GoKwik x Iconic | RTO 35% -> 8%; checkout +67%; pre-delivery confirmation + data risk blocking | [vendor] | Pre-dispatch prevention vs post-failure rescue; discount/prepaid incentives are outside our no-discount rule |
| Ravan.ai Agni x D2C logistics platform | NDR resolution 34% -> 71%; RTO -52%; ₹3 AI call vs ₹18 manual | [vendor] | Voice after non-response can be high leverage; supports our optional voice design |
| Fulfill AI (Apriori) x wellness D2C | Holdout: RTO riskiest cohort 35% -> 29%; NDR resolution 22% -> 54% | [vendor], measured vs holdout | Best methodological model: randomised holdout, as-assigned analyses, report ranges |
| Futwork x Traya / Lenskart | 34% failures flagged fake/recoverable; 58.65% connected calls conclusive; reverse-pickup failures 42% mislabelled | [vendor] | Fake-attempt evidence and human handoff are real operating problems; numbers self-reported |

### 3.2 Global carriers and delivery preferences

- **UPS My Choice / Access Point** [official annual report + press]: 2-hour windows, alternate pickup, pre-sign, vacation hold; 46M+ members by June 2018 and 24,000+ Access Points in 2015. TTNews (2013) reports a 40% cut in delivery attempts; WiWo reports UPS saying US failed first attempts fell by 30 percentage points (unverified framing). Lesson: *choice of time/place* is a first-class rescue outcome, not just "try again".
- **DHL On Demand Delivery** [vendor press]: 3.5M Australian shipments in 2016, six delivery options. **DHL Germany whitepaper 2024** [carrier]: doorstep first-attempt NPS +73 vs -13 after redirect to branch/Packstation; 33.9% of 2023 shipments steered via delivery options; 12.6% of failed deliveries from wrong customer data; EUR 19.51 average merchant cost per failed delivery (citing Loqate). Lesson: avoid redirect pain; offer options early.
- **FedEx Delivery Manager** [official]: redirect to retail locations, redelivery, vacation hold, pre-sign, alerts; paid date/time reroute. Wine DTC data cited in a FedEx deck: ~81% zero failed attempts, 19% first-attempt failure, 2% ultimately returned. Lesson: preference and visibility reduce failed attempts; wine is a niche cohort.
- **Academic: van Duin et al. (2016)** [peer-reviewed]: first-time attended home delivery success ~75%; up to 4 attempts before return; pre-delivery contact and deliver-to-neighbour are the most promising rework reducers (average ~11% rework reduction potential, sd 6.4). Lesson: contact before the next attempt matters more than after multiple failures.
- **Loqate 2021 survey** [independent-commissioned, 304 retail execs + 3,040 consumers US/UK/DE]: first-attempt failure US 8% at $17.20, Germany 7% at EUR 14.69, UK 6% at GBP 11.60; bad addresses delayed 41% and failed 39%; 74% of businesses say bad address data causes up to 25% of failures. Lesson: address quality is a primary lever and should be validated before a truck rolls.
- **Royal Mail neighbour trial (Ofcom 2012)** [regulator]: ~40% reduction in undeliverable items returned to delivery offices; redelivery requests -9.2%; 92% of recipients satisfied when item went to a neighbour. Lesson: alternate delivery location helps, with opt-out preferences.
- **Royal Mail automatic redelivery (2023 filing)** [carrier/regulatory]: >99% of parcels delivered on first or second attempt after May 2023; >99% may reflect a broad operational programme, not one feature. Lesson: an automatic next-day retry plus easy alternate instructions reduces returns, but is carrier-operated.
- **Australia Post 2021 report** [official carrier research]: requiring a signature is the biggest obstacle; 69% of 2,000+ surveyed recipients prefer safe place over signing; moving 55 retailers away from signature cut carding rates nearly in half with almost no lost-in-transit increase. **Australia Post 2016 redelivery trial** [regulator]: 63% success, discontinued as not commercially viable at current pricing. Lesson: choice (safe place/neighbour/collection point) beats a single redelivery option; cost matters.

### 3.3 LatAm and SEA COD confirmation

- **VTEX x Grupo Lider (Brazil, WhatsApp)** [vendor]: 92% automated resolution, 16% revenue growth, 8,000+ AI-initiated interactions/month. Lesson: WhatsApp conversational commerce at scale works in Brazil; self-reported.
- **Talkyria (Colombia/Mexico voice AI)** [vendor; explicitly observational, not causal]: AI-call-confirmed orders delivered 80.4% vs 73.8% unconfirmed (39,557 vs 283,365 orders with final logistics state); 75.2% of answered buyers confirm (Mexico up to 77.8%). Lesson: confirmation calls correlate with delivery; selection bias likely (who answers/confirms differs).
- **Fufills LatAm COD guide** [vendor blog]: claims 25-40% COD RTO without confirmation vs 10-18% with hard-gate confirmation; pre-WhatsApp notice 30 min before call improves answer rate 15-20% in Mexico. Lesson: WhatsApp pre-notification + voice confirmation is a pattern; treat numbers as vendor estimates.
- **Aló country guide** [aggregator citing AMVO, Capece, EnvíaMe, D-One, Dropi, Fluxi, Deloitte]: no official country-level COD return statistics; bands range 18-32% COD returns vs 2-4% prepaid; Colombia delivery 45-65% without confirmation vs 70-85% with (Dropi material via Fluxi). Key insight: city + carrier explain more variance than country; define returned/dispatched denominator and exclude pre-dispatch cancels.
- **eGrow Mexico/Indonesia** [vendor]: WhatsApp pre-confirmation templates; Indonesia RTO claimed 25-35%, proactive WhatsApp/AI verification could cut to under 15-20%. Lesson: template-based confirmation is standard; vendor claims require local validation.
- **J&T Express Surabaya study (2026)** [peer-reviewed qualitative]: COD address validation not automated; relies on courier experience + manual WhatsApp/phone; upstream API misalignment enables fake tracking/cross-marketplace fraud; three physical attempts required before RTS; ~80 COD parcels/courier/day. Lesson: run NDR rescue only if carrier APIs and address checks are real; fraud can begin upstream.
- **FlowKirim / AeroChat / COD PRO / Easysell** [vendor]: FlowKirim defaults to one reminder after 3h and 24h no-reply auto-cancel/hold; AeroChat uses Confirm/Cancel buttons with address read-back; COD PRO adds automated voice confirmation; Easysell claims WhatsApp OTP cuts RTO 30-40%. Lesson: market norms align with one confirmation + one reminder + human fallback; claims are vendor-reported.

### 3.4 What transfers to Dellivery and what does not

**Transfers**
- Speed matters: contact within minutes of the failed attempt; before the parcel enters return logistics.
- Language-matched, low-friction confirmation: a small number of clear options (reattempt slot, address fix, prepaid, RTO) is better than open-ended chat.
- Address and pincode validation before promising delivery.
- One reminder, then human handoff; avoid spam.
- Verified write-back and no double-booking are operational requirements, not nice-to-haves.
- Measure with as-assigned holdout, not only answered/confirmed subsets; report cost per rescued and RTO separately.

**Does not transfer cleanly**
- Raw conversion numbers across brands/cities/carriers; definitions of RTO vs undelivered vs return differ.
- Discount-led prepaid conversion (Iconic, etc.) conflicts with the explicit "do not offer discounts" constraint.
- Carrier-operated redelivery/safe-place success depends on carrier capability, which the mock TMS does not expose except basic reattempt/address/prepaid/RTO/opt-out.
- Pre-dispatch COD confirmation cases (Engage, GoKwik Smart COD) are adjacent but not the same as post-failure NDR rescue.

---

## 4. Source quality and "do not cite" list

**Useful market statistics (with definitions)**
- Meesho RHP (audited marketplace): COD undelivered 22.30% vs prepaid 2.72% in FY25; H1 FY26 24.15% vs 3.61%; COD share of shipped orders 72% Apr-Sep 2025. Not directly comparable to brand RTO rates.
- ClickPost FY2026 D2C network: COD RTO 37.51% vs prepaid 5.28%; blended RTO 6.6% metro -> 12.0% Tier 3; 97% of RTOs begin with a failed attempt; 48% of NDRs end as RTO; one NDR -> 20.2% RTO, two NDRs -> 45.5% RTO. Vendor network self-reported.
- Qikink: COD RTO 30.1% vs prepaid 1.5% (vendor/self-reported).
- Shipway ShipNotes FY25 (quoted by Amazon Shipping India): COD/non-prepaid RTO ~26% overall, up to ~35% in some cohorts; prepaid <2%; first attempt within 1-2 days -> 22% vs 5+ days -> 35%. Vendor report.
- ClickPost "Great Indian Festive Report 2026": RTO 11% (2025) -> 10% (2026), prepaid share 50.3% -> 52%, failed attempts 22% -> 21% (~400 brands, 80M+ orders). Vendor platform data.
- TopEdge AI source audit (DOI 10.5281/zenodo.25408264) notes every published India figure comes from a vendor selling an RTO/COD product and definitions differ. Cite this caveat whenever a number is used in a pitch.

**Do not cite as evidence**
- NimbleBiz "Tressa Haircare" case: page explicitly says "Illustrative example. The client name, conversation and figures are representative, based on industry benchmarks." It is not a real case.
- codingclave.com WATI NDR example: page explicitly calls it "a made-up example, not a client case study."
- Any single vendor number presented as a guaranteed outcome; use ranges, label self-reported, and pair with a pilot measurement plan.

**Pilot measurement plan (week 1 and 4-week pilot)**
1. Randomise eligible NDRs at brand/city/carrier level: 50% rescue flow, 50% current manual control, or stepped-wedge if control is ethically/operationally hard. Analyse as-assigned, not only answered/confirmed.
2. Primary metric: RTO rate = returned/dispatched over a fixed observation window, with pre-dispatch cancels excluded from both arms. Report COD-only and blended separately.
3. Secondary: reach within 30 minutes (server + provider receipt), rescue rate (verified plan / contacted and / all eligible), re-attempt success (delivered after reschedule / reattempt scheduled), median time to verified outcome, opt-out and complaint rate, cost per rescued.
4. Guardrails: wrong-reschedule rate (must be 0), duplicate booking attempts, opt-out leakage (0), no-promise violations (0), PII incidents (0), after-hours calls (0).
5. Statistical humility: Fulfill AI's illustrative 24% vs 29% across 2,000 COD orders is a 5-point difference with a range of roughly 1-9 points. Do not call a small pilot a win without the interval.

---

## 5. Compliance and privacy design implications

### WhatsApp (for future real provider integration)
- The 24-hour customer service window opens/resets whenever the customer messages or calls the business. Inside it, free-form service messages are allowed; outside it, only pre-approved templates. Opt-in is still required; the window does not create consent. [official]
- Service messages are billed in the SERVICE category from 2026-10-01. India rates observed: marketing ~INR 0.86, utility/authentication/service ~INR 0.115 per message; utility volume tiers step down. [official]
- Business policy requires respecting all opt-out/block requests and only contacting users with opt-in permission. STOP is our chosen keyword, not a Meta-mandated word. Never put discount/upsell copy in a utility template or it becomes Marketing.
- **Gap in this repo:** the primary chat is still tokenized web chat; the optional Twilio WhatsApp adapter handles signed inbound webhooks and ops replies only for an existing WhatsApp thread. Proactive reminders/outbound nudges outside the 24h window still need an approved utility template flow (for example using `TWILIO_WHATSAPP_TEMPLATE_SID`), per-category opt-in evidence, delivery status callbacks, and a real sender provisioned in Twilio.

### TRAI TCCCPR (India voice/SMS)
- TCCCPR 2018 consolidated regulation and the 2025 Second Amendment distinguish promotional vs service calls/messages. Delivery-related information can be a service message/service voice call without explicit consent, provided it facilitates/completes an ongoing purchase and is not promotional.
- Default commercial calling window is 10:00-21:00 IST (four 2-hour bands are off by default: 00-06, 06-08, 08-10, 21-24). Schedule II Note 4 (2026 Third Amendment) says a customer's BLOCK 20 does not block transactional/service communications in any time band. [official]
- **Product guardrail:** voice calls are disabled by default and skipped during 21:00-09:00 IST. Keep this conservative guardrail even where service traffic is exempt; no promotional copy in voice/text. Add DND/service-call classification review before a real brand launch.

### DPDP Act 2023 / DPDP Rules 2025
- Requirements: consent + notice, purpose limitation, data fiduciary obligations, breach notification, erasure on withdrawal; penalties up to INR 250 crore for security safeguard breaches.
- MeitY explanatory note (verify rule text before relying in production) suggests e-commerce entities may retain personal data up to three years from last interaction or rules coming into force, whichever is later, unless legally required. Breaches must be notified to affected data principals without delay in the prescribed manner.
- **Built now:** privacy scrubber before LLM calls, phone masking, no raw text in logs, API key encryption, RBAC, opt-out state, bounded history and redacted pending context in prompts.
- **Still needed for production:** privacy notice and lawful basis per brand, consent/opt-out evidence store, retention/erasure job, data processing agreements with LLM/Twilio/BSP, breach notification runbook, data access/export/deletion handling. Twilio voice introduces a subprocessor and call-metadata/PII handling that must be covered.

---

## 6. Brief compliance audit (M1-M6, G1/G2, bonuses, engineering)

| Area | What the brief asks | Current status | Evidence / gap |
|---|---|---|---|
| M1 Discovery note | `docs/discovery.md`, max 2 pages: users, today's process, metrics, scope/non-scope, risks | Present (60 lines, 807 words, ~5.5 KB) | Covers users, baseline, scope, metrics and risks; verified during audit |
| M2 TMS integration | client with retries/backoff, rate limiting, pagination, idempotent write-backs | Implemented and unit tested | `tests/polling.test.ts`, `tests/writeback.test.ts`; live sandbox smoke pending fresh key |
| M3 Conversation agent | right conversation per reason, customer language, structured outcome, confirm back, one reminder, polite close on refusal/abuse | Implemented; eval covers 9 outcome types and 4 languages | 253/300 on Saturday due gold Sunday collision; all non-colliding rows pass; README documents weekday-dependent expected results; live hidden eval unverified; voice optional on top |
| M4 Write-back and timeline | outcomes update TMS (reattempt, address, RTO), per-shipment timeline | Implemented | Leases, idempotency, reconciliation, recovery, timeline; full eval 177 writes, 0 replays; live lost-response smoke pending |
| M5 Ops console | live list with filters, conversation view, human takeover, metrics (contacted, resolved, rescued %, time) | Implemented; metrics extended | RBAC tests pass, production web build passes and prior demo screenshots exist; rerun full browser QA after the latest metrics/brand UI changes |
| M6 Safety | PII masked in LLM prompts/logs, no refund/discount promises, STOP opt-out | Implemented for app paths | Privacy scrubber, fail-closed interpreter, controller-owned flow, opt-out gating, reality checks; production consent/retention/DPAs pending |
| G1 Eval harness | eval on 300 sample conversations (outcome accuracy), INR cost per rescued | Implemented | `scripts/eval-pilot.ts`; 3/3 smoke; latest recorded full run 253/300 on Saturday; cost per rescued INR 0.7235; README documents expected results by weekday; remaining improvement is a date-independent eval anchor and channel cost breakdown |
| G2 Brand config | per-brand tone, allowed actions, languages | Implemented | `brand_configs`, `BrandRulesPanel.tsx`, admin `/api/brands` routes and tests |
| Bonus | outbound voice for non-responders, pincode serviceability, Tamil/Hindi script | Pincode + Tamil/Hindi script working; voice implemented/tested with URL-mode Twilio callbacks | Trial Twilio credentials available; paid account needed for unverified customers; live status callback needed for bonus credit |
| Engineering/deployment | live deployment, docs, tests | Tests/typecheck/build pass; live deployment `/api/health` verified | Public GitHub repo and walkthrough video not verified in this audit; production eval hooks are enabled and need risk acceptance; fresh live TMS/Twilio checks pending |

**Scoring readout (honest)**
- On code and local eval evidence, the mandatory product loop, safety and G1/G2 are substantially implemented.
- The biggest scoring risk is not the agent logic; it is unverified live TMS/LLM/Twilio integrations, production `ENABLE_EVAL_HOOKS=true` on unauthenticated eval routes, and date-fragile eval gold (README and architecture docs reflect the LLM-only/reality flow). The live deployment exists and health is verified; public repo/walkthrough status and a fresh full eval run remain unverified.
- The walkthrough will ask about a wrong reschedule to the ops head and week-1 measurement. The answer should use the write-intent timeline, idempotency/conflict evidence, and the holdout plan above; do not claim the pilot hit the 31% -> <24% RTO target from this local build.

---

## 7. Residual issue register and prioritized roadmap

### P0 - Before submission (scoring blockers)
1. Confirm the public GitHub repository contains the latest code and README; push the pending phone-routing changes and record the walkthrough video.
2. Verify the live deployment env: rotated `APP_SECRET`, `SESSION_SECRET`, strong ops passwords, fresh TMS key, Twilio vars and `DEMO_REDIRECT_PHONE`. Decide whether `ENABLE_EVAL_HOOKS=true` is acceptable on the public production URL; the two eval hooks are unauthenticated by design and currently enabled in `render.yaml`.
3. Rerun `npm run build` after any edits and smoke the live UI (landing, chat token, ops login, filters, takeover, brand admin, metrics) and all eval hooks.
4. Keep docs current: README/architecture cover 16 files/163 tests, operator URL redaction, exact prepaid/payment-pending lifecycle, link redaction in previews/message bodies, local address extraction and strict PII scrubbing, LLM-only fail-closed semantics, reality-check env and the weekday-dependent eval baseline. Re-run the full eval when LLM credentials are configured.
5. Run `npm run smoke:tms` with a fresh TMS key and one end-to-end live conversation; verify polling, write-back and reconciliation on the hosted sandbox.
6. Record the 20-minute walkthrough: scope trade-offs, wrong-reschedule explanation, week-1 measurement, demo of voice-disabled default and opt-in voice.

### P1 - Robustness and evaluation integrity
7. Make eval dates deterministic: simulate a fixed non-Sunday anchor or compute gold `day_offset` dates off Sundays so the raw score is stable; README documents Friday/Saturday expected results.
8. Add HTTP-level lost-response test (TMS returns success then drops response) and 409 conflict test through the eval mock or a dedicated fault-injection script; verify no double-booking and correct timeline.
9. Add live-provider contract test for Twilio (test credentials or Twilio test mode), status callback handling and call outcome metrics.
10. Expand multilingual/adversarial test pack: Tamil script/romanized, Hinglish negation, abuse escalation, fake "STOP" vs real stop, "manager/refund" pressures. Add a browser/manual QA pass for the ops console.

### P2 - Production pilot readiness
11. Finish the Twilio WhatsApp adapter for production: provision sender/Sandbox and stable public HTTPS, add approved utility templates for outbound messages outside the 24h window, opt-in records, delivery receipts/status callbacks, template category hygiene (no discounts in utility), and live signature contract tests. Signed inbound routing and ops REST replies are implemented and unit-tested.
12. DPDP pack: privacy notice, consent/opt-out evidence, retention/erasure job, subprocessor DPAs, breach runbook, data access/deletion procedure.
13. Prepaid confirmation hardening: exact-`PREPAID` rescue, `payment_pending` lifecycle, GET-only scheduler/message reconciliation, no prepaid re-POST and confirmation source/timestamps are implemented. Remaining for a live pilot: connect the real payment-gateway link host and, if available, a signature-verified provider webhook that accelerates the same exact-state confirmation without changing the GET-only no-re-POST invariant.
14. Ops hardening: SLA reports, cost breakdown by channel, alerting for stuck intents/backlog, rate-limit dashboards (brand admin UI now exists).
15. Holdout pilot with one brand/city/carrier cell; pre-register RTO/re-attempt definitions and sample size; do not expand until guardrails (zero duplicate booking, zero opt-out leak) hold.

---

## 8. Appendix: local evidence snapshot (2026-12-26)

- `npm run typecheck`: pass (server + web).
- `npm test`: 16 test files, 163 tests passed (re-run 2026-12-27 after adding operator message-body and preview URL-redaction regression coverage).
- Earlier eval snapshots before the latest LLM-only/reality/payment changes are historical. The best verified results available are the 3-row smoke and the Saturday 253/300 baseline below; a fresh full run with configured semantic-interpreter credentials was not possible in this shell.
- 3-row eval smoke against audit Postgres `ndr-audit-pg` (`postgres://ndr:ndr@127.0.0.1:55433/ndr_rescue`, `pilot-3smoke.jsonl` with reattempt/address/no_reply): 3/3 passed, writes=2, replays=0, contacted=3, rescued=2, reminders=1, awaitingOps=1, costPerRescued=INR 0.48, voiceCalls=0, reachedWithin30Min=3, reachWithin30MinRate=1, medianTimeToFirstContactMs=1452, medianTimeToVerifyMs=1355 (latest rerun; timings vary slightly run to run).
- Latest recorded full 300-row eval on Saturday 2026-12-26: 253/300 passed, 47 failed (all reattempt gold `day_offset=1` = Sunday), writes=177, replays=0, contacted=300, rescued=136, rescueRate=0.4533, rto=26, optedOut=15, closed=20, awaitingOps=21, reminders=21, costTotal=INR 98.40, costPerRescued=INR 0.7235, medianTimeToVerifyMs=197,987, all non-colliding rows passed.
- Full eval output artifacts: `%TEMP%\eval300_now.out.txt`; 3-row dataset: `%TEMP%\pilot-3smoke.jsonl`; earlier unrelated temp files (`eval300.out.txt`, `eval300.err.txt`, `pilot-3fail.jsonl`) may be stale; `pilot15.jsonl` is mojibake and should not be used.
- For deeper source detail and URLs, see `C:\Users\varah\Downloads\Accio-opencode-conversations-2026-12-24\RESEARCH-NOTES.md` (Batches 1-7). This synthesis intentionally summarizes the highest-signal cases; the notes contain the full citation list.

---

### Closing note

The strongest version of this product is not "an AI that chats". It is a disciplined rescue operation: contact fast, respect language and consent, collect a confirmed plan, verify it in the TMS without double-booking, surface exceptions to humans, and prove impact against a control group. The code now implements that loop with tests; the remaining work is mostly proving it live and closing the production trust gaps above.
