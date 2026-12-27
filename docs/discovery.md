# Discovery: Dellivery NDR Rescue Pilot

## Context and problem

About 18% of Dellivery's cash-on-delivery shipments fail on the first attempt and become non-delivery reports (NDRs). A 40-person desk in Gurugram works a spreadsheet to recover them, reaches roughly 35% of customers, and often reaches them after the courier has already marked a return. Each return-to-origin (RTO) costs the brand INR 150–200 in two-way freight, and brands are leaving over RTO rates.

The pilot replaces that reactive process with a rescue agent that contacts every NDR customer within 30 minutes of the failed attempt, resolves what can be resolved in chat, and writes a verified outcome into the courier system before the next run.

## Users and jobs

- **NDR desk agent** — see every active conversation, filter the queue, read the history and timeline, take over a conversation, and leave an internal note when a customer needs a human.
- **NDR supervisor / ops head** — monitor the funnel and outcomes, verify that TMS changes are confirmed, and see cost per rescued shipment.
- **Dellivery brand / TMS operations** — keep brand-specific languages, tone, and allowed actions under control while preventing duplicate courier bookings.
- **Affected customer** — reply in English, Hindi, Hinglish, or Tamil and get a clear path to a new slot, corrected address, prepaid conversion, or return.

## Today's process

1. Courier marks an attempt failed and TMS exposes an NDR event in a paginated feed (50 per page).
2. The desk calls from a spreadsheet; many customers are unreachable or have already moved to RTO.
3. If reached, an agent verbally agrees a change and manually updates the shipment.
4. There is no reliable confirmation that a slot/address change reached the courier, and retries can double-book a shipment.

## Pilot scope

- Poll or receive NDR events from the TMS, then create one rescue conversation per shipment and greet the customer in their preferred language.
- Handle multilingual replies deterministically, including script-mixed Hindi/English and Tamil:
  - **New delivery slot** — today through 3 days ahead, Sunday excluded, morning/afternoon/evening slots; confirm before writing.
  - **Corrected address** — collect house/line, landmark, and pincode; validate the pincode through the TMS serviceability endpoint first.
  - **Prepaid conversion** — for COD-not-ready customers, update payment mode and return the TMS payment link; never offer discounts.
  - **RTO** — for customers who insist they did not order or refuse delivery; confirm in the TMS.
  - **STOP / opt-out** — call the TMS opt-out endpoint and never message again.
  - **Abuse** — end politely; remind once if there is no reply, then hand off to ops rather than spamming.
  - **Optional voice bonus** — after one unanswered reminder, if Twilio is configured and the customer has a valid Indian mobile, attempt at most one short voice prompt outside 21:00–09:00 IST; quiet hours, invalid numbers and call failures hand off to ops immediately and voice never redials.
- Write outcomes with retry/backoff, rate limiting, an `Idempotency-Key`, and state verification so a lost response never becomes a duplicate reschedule or an unverified rescue.
- Give the desk a live queue, conversation view, timeline, human takeover, filters, and role-appropriate metrics (contacted, resolved, rescued, time to resolve, and cost per rescue).
- Avoid sending customer phone numbers or addresses to third-party AI services; logs and views should minimise or mask PII.

## Success measures (4 weeks)

- RTO rate on pilot brands falls from 31% to below 24%.
- Re-attempt success rises above 70%.
- Median time to resolve is under 2 hours.
- Every NDR customer is contacted within 30 minutes of the failed attempt.
- Cost per rescued shipment is kept below the INR 10 finance target, with a breakdown available to ops.

## Out of scope

- Replacing the courier's routing or dispatch system, collecting payments, or issuing refunds.
- Building a full Meta WhatsApp Business Platform integration for the pilot; the primary product surface is tokenized web chat, with an optional Twilio WhatsApp webhook/reply adapter for a provisioned sender.
- Changing TMS slot rules, pincode serviceability data, or brand policy outside the configured actions.

## Risks and assumptions

- **Flaky, rate-limited TMS** (30 requests/minute per key, intermittent 5xx, lost write responses): use conservative client-side limits, retries with `Retry-After`, idempotency keys, and post-write reconciliation.
- **Duplicate or stale NDR events**: poll paginated open events, deduplicate by AWB/NDR id, and re-check state before writing.
- **Address and timing errors**: enforce pincode validity/serviceability, IST dates, no Sunday re-attempts, and explicit customer confirmation before a write.
- **Language and emotional context**: Hindi/Hinglish/Tamil variations and abusive replies require safe deterministic handling and an easy human handoff.
- **Voice consent and cost**: voice is off by default, quiet-hour gated and single-attempt only; live Twilio needs separate call opt-in, subprocessor/DPA review and per-call cost accounting.
- **Privacy/compliance**: STOP is absolute; no customer PII goes to external AI; server logs avoid message and address content.
- **Assumptions**: the TMS supplies payment links and authoritative shipment state; browser chat is an acceptable pilot stand-in for WhatsApp; ops users sign in with role-based access; timestamps use Asia/Kolkata.
