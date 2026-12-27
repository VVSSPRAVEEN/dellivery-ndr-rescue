import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  actionLabel,
  describeNextAttempt,
  formatDateTime,
  formatEventType,
  formatInr,
  formatPayload,
  formatTime,
  humanize,
  INTENT_STATE_LABELS,
  isTerminalStatus,
  languageLabel,
  messageKindLabel,
  senderLabel,
  statusMeta,
} from "./format";
import { Icon } from "./icons";
import type { ConversationDetail, OpsCapability, TimelineEvent, WriteIntentView } from "./types";

type Tab = "messages" | "timeline" | "writeback";

function initialsOf(name: string | null): string {
  if (name === null || name.trim() === "") return "?";
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

function detailValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(detailValue).join(", ");
  try {
    return JSON.stringify(value);
  } catch {
    return "—";
  }
}

function intentTone(state: string): string {
  if (state === "confirmed") return "success";
  if (state === "failed") return "danger";
  if (state === "conflict" || state === "unknown" || state === "pending") return "warning";
  return "neutral";
}

function TimelineRow({ event }: { readonly event: TimelineEvent }) {
  const entries = event.detail === null ? [] : Object.entries(event.detail);
  return (
    <li className="timeline-row">
      <span className="timeline-row__dot" aria-hidden="true" />
      <div className="timeline-row__body">
        <div className="timeline-row__top">
          <strong>{formatEventType(event.eventType)}</strong>
          <time dateTime={event.createdAt}>{formatDateTime(event.createdAt)}</time>
        </div>
        {entries.length > 0 ? (
          <dl className="timeline-row__detail">
            {entries.map(([key, value]) => (
              <div key={key}>
                <dt>{humanize(key)}</dt>
                <dd>{detailValue(value)}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    </li>
  );
}

function IntentCard({ intent }: { readonly intent: WriteIntentView }) {
  const stateLabel = INTENT_STATE_LABELS[intent.state] ?? humanize(intent.state);
  return (
    <article className="intent-card">
      <header className="intent-card__head">
        <div>
          <p className="eyebrow">Write request #{intent.id}</p>
          <h4>{actionLabel(intent.action)}</h4>
        </div>
        <span className={`badge badge--${intentTone(intent.state)}`}>{stateLabel}</span>
      </header>
      <dl className="kv-grid kv-grid--compact">
        <div>
          <dt>Attempts</dt>
          <dd>{intent.attempts}</dd>
        </div>
        <div>
          <dt>Last HTTP status</dt>
          <dd>{intent.lastStatus === null ? "—" : intent.lastStatus}</dd>
        </div>
        <div>
          <dt>Confirmed</dt>
          <dd>{formatDateTime(intent.confirmedAt)}</dd>
        </div>
        <div>
          <dt>Next retry</dt>
          <dd>{formatDateTime(intent.nextRetryAt)}</dd>
        </div>
      </dl>
      {intent.nextAttempt === null ? null : (
        <p className="intent-card__highlight">
          <Icon name="clock" size={15} /> Confirmed plan: {describeNextAttempt(intent.nextAttempt)}
        </p>
      )}
      {intent.paymentLinkPresent ? (
        <p className="intent-card__highlight">
          <Icon name="check" size={15} /> Payment link returned by TMS
        </p>
      ) : null}
      {intent.errorMessage === null ? null : (
        <p className="form-error form-error--soft">
          <Icon name="alert" size={14} />
          {intent.errorCode === null ? "" : `${intent.errorCode}: `}
          {intent.errorMessage}
        </p>
      )}
      {intent.idempotencyKey === undefined ? null : (
        <div className="intent-card__key">
          <span className="field__label">Idempotency key</span>
          <code title={intent.idempotencyKey}>{intent.idempotencyKey}</code>
        </div>
      )}
      {intent.payload === undefined ? null : (
        <details className="payload-details">
          <summary>Request payload</summary>
          <pre>{formatPayload(intent.payload)}</pre>
        </details>
      )}
      <p className="intent-card__stamp">
        Created {formatDateTime(intent.createdAt)} · Updated {formatDateTime(intent.updatedAt)}
      </p>
    </article>
  );
}

export function ConversationDetailPanel({
  detail,
  loading,
  busyAction,
  capabilities,
  actorName,
  onTakeover,
  onFlag,
  onRelease,
  onReload,
}: {
  readonly detail: ConversationDetail | null;
  readonly loading: boolean;
  readonly busyAction: string | null;
  readonly capabilities: readonly OpsCapability[];
  readonly actorName: string;
  readonly onTakeover: (text: string) => Promise<boolean>;
  readonly onFlag: (flag: boolean) => Promise<void>;
  readonly onRelease: () => Promise<void>;
  readonly onReload: () => void;
}) {
  const [tab, setTab] = useState<Tab>("messages");
  const [replyOpen, setReplyOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setTab("messages");
    setReplyOpen(false);
    setDraft("");
  }, [detail?.id]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (detail === null) {
    return (
      <section className="panel detail-panel detail-panel--empty" aria-label="Conversation detail">
        {loading ? (
          <div className="empty-state">
            <span className="spinner spinner--lg" aria-label="Loading conversation" />
            <h3>Loading conversation…</h3>
          </div>
        ) : (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="chat" size={24} />
            </span>
            <h3>Select a conversation</h3>
            <p>Choose a customer from the queue to see their conversation and delivery status.</p>
          </div>
        )}
      </section>
    );
  }

  const terminal = isTerminalStatus(detail.status);
  const meta = statusMeta(detail.status);
  const busy = busyAction !== null;
  const canReply = capabilities.includes("conversation:reply");
  const canFlag = capabilities.includes("conversation:flag");
  const canRelease = capabilities.includes("conversation:release");
  const canShare = capabilities.includes("conversation:share");
  const canChangeOps = canReply || canFlag || canRelease;
  const senderName = actorName.trim() || "Support team";
  const chatPath = detail.chatPath;
  const chatUrl = chatPath === undefined ? "" : `${window.location.origin}${chatPath}`;

  const copyLink = async (): Promise<void> => {
    if (chatPath === undefined) return;
    try {
      await navigator.clipboard.writeText(chatUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const submitReply = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const text = draft.trim();
    if (text === "" || busy || terminal || !canReply) return;
    const ok = await onTakeover(text);
    if (ok) {
      setDraft("");
      setReplyOpen(false);
    }
  };

  const messages = detail.messages;
  const intents = [...detail.writeIntents].reverse();
  const cost = detail.cost;

  return (
    <section className="panel detail-panel" aria-label="Conversation detail">
      <header className="detail-head">
        <div className="detail-head__identity">
          <span className={`avatar avatar--${meta.tone} avatar--lg`} aria-hidden="true">
            {initialsOf(detail.customerName)}
          </span>
          <div>
            <p className="eyebrow">
              {detail.id} <span className="dot-sep" /> {detail.brand}
            </p>
            <h2>{detail.customerName ?? "Unknown customer"}</h2>
            <p className="detail-head__sub">
              <span className="mono">{detail.awb}</span>
              <span className="dot-sep" />
              {languageLabel(detail.language)}
              <span className="dot-sep" />
              {humanize(detail.ndrReason)}
            </p>
          </div>
        </div>
        <div className="detail-head__side">
          <div className="detail-head__badges">
            <span className={`badge badge--${meta.tone}`}>{meta.label}</span>
            {detail.outcomeAction === null ? null : (
              <span className="badge badge--success">{actionLabel(detail.outcomeAction)}</span>
            )}
            {detail.needsOps ? <span className="badge badge--warning">Needs ops</span> : null}
            {detail.takeover ? <span className="badge badge--info">Takeover</span> : null}
          </div>
          {chatPath !== undefined && canShare ? (
            <div className="detail-head__actions">
              <a className="btn btn--primary btn--sm" href={chatPath} target="_blank" rel="noreferrer">
                <Icon name="chat" size={15} /> Open chat
              </a>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void copyLink()}
                title={chatUrl}
              >
                <Icon name={copied ? "check" : "copy"} size={15} />{" "}
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
          ) : null}
        </div>
      </header>

      {detail.needsOps && !detail.takeover ? (
        <div className="callout callout--warn" role="status">
          <Icon name="alert" size={17} />
          <div>
            <strong>Customer is waiting for a human</strong>
            <p>Automation has paused on this chat. Reply below to take over, or return it to automation.</p>
          </div>
        </div>
      ) : null}
      {detail.takeover ? (
        <div className="callout callout--teal" role="status">
          <Icon name="users" size={17} />
          <div>
            <strong>You are handling this chat</strong>
            <p>The assistant will not reply while takeover is active. Release it when you are done.</p>
          </div>
          {canRelease ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={busy || terminal}
              onClick={() => void onRelease()}
            >
              {busyAction === "release" ? "Releasing…" : "Release to automation"}
            </button>
          ) : null}
        </div>
      ) : null}
      {detail.pending !== null && !terminal ? (
        <div className="callout callout--soft" role="status">
          <Icon name="clock" size={16} />
          <div>
            <strong>Assistant is collecting details</strong>
            <p>
              {actionLabel(typeof detail.pending.action === "string" ? detail.pending.action : null)} ·{" "}
              {humanize(typeof detail.pending.stage === "string" ? detail.pending.stage : null)}
            </p>
          </div>
        </div>
      ) : null}

      <div className="detail-grid">
        <div className="detail-info">
          <dl className="kv-grid">
            <div>
              <dt>AWB (customer login ID)</dt>
              <dd className="mono">{detail.awb}</dd>
            </div>
            <div>
              <dt>Phone (customer login password)</dt>
              <dd>{detail.customerPhone ?? detail.customerPhoneMasked}</dd>
            </div>
            <div>
              <dt>NDR reason</dt>
              <dd>{humanize(detail.ndrReason)}</dd>
            </div>
            <div>
              <dt>Payment</dt>
              <dd>
                {humanize(detail.paymentMode)} · {humanize(detail.paymentState)}
                {detail.codAmount === null || detail.codAmount === undefined
                  ? ""
                  : ` · ₹${String(detail.codAmount)} COD`}
              </dd>
            </div>
            {detail.paymentState !== "cod" ? (
              <div>
                <dt>Payment follow-up</dt>
                <dd>
                  {detail.paymentLinkPresent ? "Link sent" : "No link"} ·{" "}
                  {detail.paymentConfirmedAt !== null
                    ? `confirmed ${formatDateTime(detail.paymentConfirmedAt)}`
                    : detail.paymentNextCheckAt !== null
                      ? `next check ${formatDateTime(detail.paymentNextCheckAt)}`
                      : "not confirmed"}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>NDR attempted</dt>
              <dd>{formatDateTime(detail.ndrAttemptedAt)}</dd>
            </div>
            <div>
              <dt>First contacted</dt>
              <dd>{formatDateTime(detail.firstContactedAt)}</dd>
            </div>
            <div>
              <dt>Outcome verified</dt>
              <dd>{formatDateTime(detail.outcomeVerifiedAt)}</dd>
            </div>
          </dl>
          <div className="address-card">
            <span className="address-card__icon">
              <Icon name="pin" size={17} />
            </span>
            <div>
              <span className="field__label">Delivery address on file</span>
              <p>
                {[detail.address.line1, detail.address.city, detail.address.pincode]
                  .filter((part): part is string => part !== null && part !== "")
                  .join(", ") || "No address on file"}
              </p>
            </div>
          </div>
        </div>

        <div className="ops-box">
          {terminal ? (
            <div className="ops-box__terminal">
              <Icon name="shield" size={18} />
              <p>
                This conversation is <strong>{meta.label.toLowerCase()}</strong>. Messages and TMS
                writes are locked.
              </p>
            </div>
          ) : !canChangeOps ? (
            <div className="ops-box__terminal">
              <Icon name="shield" size={18} />
              <p>
                Your role can view this conversation, but cannot reply or change its automation
                state.
              </p>
            </div>
          ) : (
            <>
              <div className="ops-box__row">
                <div>
                  <strong>{detail.takeover ? "Takeover active" : "Automation active"}</strong>
                  <p>
                    {!canReply
                      ? "You can flag this conversation for a supervisor."
                      : detail.takeover
                        ? canRelease
                          ? `Reply again as ${senderName}, or release the chat to return control.`
                          : `Reply again as ${senderName}.`
                        : detail.needsOps
                          ? `Your reply as ${senderName} will also take over the conversation.`
                          : `Take over to reply as ${senderName}.`}
                  </p>
                </div>
                {canReply && !detail.takeover ? (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={busy}
                    onClick={() => setReplyOpen((value) => !value)}
                  >
                    <Icon name="chat" size={15} /> {replyOpen ? "Close reply" : `Reply as ${senderName}`}
                  </button>
                ) : null}
              </div>
              <div className="ops-box__row ops-box__row--secondary">
                {canReply && detail.takeover ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => setReplyOpen((value) => !value)}
                  >
                    <Icon name="send" size={14} />{" "}
                    {replyOpen ? "Close reply" : "Send another message"}
                  </button>
                ) : null}
                {canFlag ? (
                  <button
                    type="button"
                    className={`btn btn--sm ${detail.needsOps ? "btn--ghost" : "btn--quiet"}`}
                    disabled={busy}
                    onClick={() => void onFlag(!detail.needsOps)}
                  >
                    <Icon name={detail.needsOps ? "check" : "alert"} size={15} />
                    {busyAction === "flag"
                      ? "Updating…"
                      : detail.needsOps
                        ? "Unflag / return to automation"
                        : "Flag for ops"}
                  </button>
                ) : null}
              </div>
              {canRelease && !detail.takeover ? (
                <button
                  type="button"
                  className="link-danger"
                  disabled={busy}
                  onClick={() => void onRelease()}
                >
                  {busyAction === "release"
                    ? "Releasing…"
                    : "No message needed — release to automation"}
                </button>
              ) : null}
              {canReply && replyOpen ? (
                <form className="ops-compose" onSubmit={(event) => void submitReply(event)}>
                  <label className="sr-only" htmlFor="ops-reply">
                    Reply to customer
                  </label>
                  <textarea
                    id="ops-reply"
                    rows={3}
                    value={draft}
                    maxLength={4000}
                    placeholder={`Write to ${detail.customerName ?? "the customer"}…`}
                    autoFocus
                    disabled={busy}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <div className="ops-compose__foot">
                    <span>Sent as {senderName} · pauses the assistant</span>
                    <button
                      type="submit"
                      className="btn btn--primary btn--sm"
                      disabled={busy || draft.trim() === ""}
                    >
                      <Icon name="send" size={14} />
                      {busyAction === "takeover" ? "Sending…" : "Send & take over"}
                    </button>
                  </div>
                </form>
              ) : null}
            </>
          )}
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Conversation details">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "messages"}
          className={`tab${tab === "messages" ? " tab--active" : ""}`}
          onClick={() => setTab("messages")}
        >
          Messages <span>{messages.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "timeline"}
          className={`tab${tab === "timeline" ? " tab--active" : ""}`}
          onClick={() => setTab("timeline")}
        >
          Timeline <span>{detail.timeline.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "writeback"}
          className={`tab${tab === "writeback" ? " tab--active" : ""}`}
          onClick={() => setTab("writeback")}
        >
          TMS write-back <span>{detail.writeIntents.length}</span>
        </button>
        <button
          type="button"
          className="icon-btn detail-refresh"
          onClick={onReload}
          aria-label="Refresh selected conversation"
          disabled={loading}
        >
          <Icon name="refresh" size={16} />
        </button>
      </div>

      <div className="tab-panel" role="tabpanel">
        {tab === "messages" ? (
          <div className="detail-messages">
            {messages.length === 0 ? (
              <p className="empty-inline">No messages have been sent yet.</p>
            ) : (
              messages.map((message) => {
                if (message.sender === "system") {
                  return (
                    <p key={message.id} className="detail-system-line">
                      {message.body}
                    </p>
                  );
                }
                return (
                  <div
                    key={message.id}
                    className={`detail-msg detail-msg--${message.sender}`}
                  >
                    <div className="detail-msg__head">
                      <strong>
                        {message.sender === "customer"
                          ? detail.customerName ?? "Customer"
                          : message.sender === "ops"
                            ? message.senderName?.trim() || "Support team"
                            : message.sender === "agent"
                              ? detail.brand
                              : senderLabel(message.sender)}
                      </strong>
                      <time dateTime={message.createdAt}>{formatDateTime(message.createdAt)}</time>
                    </div>
                    <p>{message.body}</p>
                    <span className="detail-msg__kind">
                      {messageKindLabel(message.kind, message.channel)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        ) : null}

        {tab === "timeline" ? (
          detail.timeline.length === 0 ? (
            <p className="empty-inline">No timeline events recorded yet.</p>
          ) : (
            <ol className="timeline">
              {detail.timeline.map((event) => (
                <TimelineRow key={event.id} event={event} />
              ))}
            </ol>
          )
        ) : null}

        {tab === "writeback" ? (
          <div className="writeback">
            {intents.length === 0 ? (
              <p className="empty-inline">
                No TMS write requests yet. The assistant only writes after the customer confirms.
              </p>
            ) : (
              intents.map((intent) => <IntentCard key={intent.id} intent={intent} />)
            )}
            {cost === undefined ? null : (
              <div className="cost-card">
                <div className="cost-card__head">
                  <div>
                    <p className="eyebrow">Messaging cost ledger</p>
                    <h4>{formatInr(cost.totalInr)}</h4>
                  </div>
                  <span className="metric-icon metric-icon--gold">
                    <Icon name="rupee" size={15} />
                  </span>
                </div>
                {cost.entries.length === 0 ? (
                  <p className="muted">No cost entries recorded.</p>
                ) : (
                  <ul className="cost-list">
                    {cost.entries.map((entry, index) => (
                      <li key={`${entry.kind}-${String(index)}`}>
                        <span>
                          {humanize(entry.kind)}
                          {entry.detail === null ? "" : ` · ${entry.detail}`}
                        </span>
                        <strong>{formatInr(entry.amountInr)}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <footer className="detail-foot">
        <span>
          Last activity {formatDateTime(detail.lastMessageAt)} · Updated {formatTime(detail.updatedAt)}
        </span>
        {detail.reminderDueAt === null ? null : (
          <span className="detail-foot__note">Reminder due {formatDateTime(detail.reminderDueAt)}</span>
        )}
        {detail.handoffDueAt === null ? null : (
          <span className="detail-foot__note">Handoff due {formatDateTime(detail.handoffDueAt)}</span>
        )}
      </footer>
    </section>
  );
}
