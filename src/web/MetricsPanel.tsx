import { formatDurationMs, formatInr, formatPercent, humanize } from "./format";
import { Icon } from "./icons";
import { RescueFlowMap } from "./RescueFlowMap";
import type { Metrics } from "./types";

const OUTCOME_ORDER = ["reattempt", "address_update", "prepaid"] as const;

const OUTCOME_COLORS: Readonly<Record<string, string>> = {
  reattempt: "var(--teal)",
  address_update: "var(--accent)",
  prepaid: "var(--gold)",
};

export function MetricsPanel({
  metrics,
  generatedAt,
}: {
  readonly metrics: Metrics;
  readonly generatedAt: string;
}) {
  const pct = Math.max(0, Math.min(1, metrics.rescueRate));
  const outcomeTotal = OUTCOME_ORDER.reduce((sum, action) => sum + (metrics.outcomes[action] ?? 0), 0);
  const outcomeRows = OUTCOME_ORDER.map((action) => ({
    action,
    count: metrics.outcomes[action] ?? 0,
    share: outcomeTotal === 0 ? 0 : (metrics.outcomes[action] ?? 0) / outcomeTotal,
  }));
  const intents = Object.entries(metrics.intentStates).sort(([, a], [, b]) => b - a);
  const confirmed = metrics.intentStates.confirmed ?? 0;
  const costPerRescue = metrics.costPerRescuedInr;
  const costTotal = metrics.costTotalInr;
  const rescuedCost = metrics.rescuedCostInr;
  const showCosts =
    metrics.financialsVisible &&
    costPerRescue !== undefined &&
    costTotal !== undefined &&
    rescuedCost !== undefined;

  return (
    <section className="metrics" aria-label="Operations overview">
      <div className="metrics__grid">
        <article className="metric-card metric-card--hero">
          <div className="metric-card__top">
            <span className="metric-label">Rescue rate</span>
            <span className="metric-pill metric-pill--teal">
              <Icon name="spark" size={13} /> Verified
            </span>
          </div>
          <div className="metric-hero">
            <div
              className="donut"
              style={{ background: `conic-gradient(var(--accent) ${pct * 360}deg, var(--line) 0deg)` }}
              aria-hidden="true"
            >
              <span className="donut__hole">
                <strong>{formatPercent(metrics.rescueRate)}</strong>
              </span>
            </div>
            <div className="metric-hero__text">
              <p>
                <strong>{metrics.rescued}</strong> rescued
              </p>
              <p className="muted">
                of {metrics.contacted} contacted · {metrics.total} total
              </p>
              <p className="metric-hero__fine">Only TMS-confirmed changes count as rescued.</p>
            </div>
          </div>
        </article>

        <article className="metric-card">
          <div className="metric-card__top">
            <span className="metric-label">Confirmed outcomes</span>
            <span className="metric-faint">{outcomeTotal} total</span>
          </div>
          <div className="outcome-bars" aria-hidden="true">
            {outcomeRows.map((row) => (
              <span
                key={row.action}
                className="outcome-bars__seg"
                style={{
                  width: `${row.share * 100}%`,
                  background: OUTCOME_COLORS[row.action] ?? "var(--muted)",
                }}
              />
            ))}
          </div>
          <ul className="outcome-list">
            {outcomeRows.map((row) => (
              <li key={row.action}>
                <span
                  className="outcome-list__dot"
                  style={{ background: OUTCOME_COLORS[row.action] ?? "var(--muted)" }}
                />
                <span className="outcome-list__label">{humanize(row.action)}</span>
                <strong>{row.count}</strong>
              </li>
            ))}
          </ul>
        </article>

        {showCosts ? (
          <article className="metric-card">
            <div className="metric-card__top">
              <span className="metric-label">Cost per rescue</span>
              <span className="metric-icon metric-icon--gold">
                <Icon name="rupee" size={15} />
              </span>
            </div>
            <p className="metric-value">{formatInr(costPerRescue)}</p>
            <p className="muted">
              {formatInr(costTotal)} total messaging cost across {metrics.contacted} contacted
            </p>
            <p className="metric-foot">{formatInr(rescuedCost)} attributed to rescued chats</p>
          </article>
        ) : (
          <article className="metric-card">
            <div className="metric-card__top">
              <span className="metric-label">Live conversations</span>
              <span className="metric-icon metric-icon--teal">
                <Icon name="users" size={15} />
              </span>
            </div>
            <p className="metric-value">{metrics.active}</p>
            <p className="muted">
              in progress after contact · {metrics.engaged} of {metrics.total} customers have replied
            </p>
            <p className="metric-foot">
              {metrics.awaitingOps} waiting for ops · {metrics.takeover} in takeover ·{" "}
              {metrics.paymentPending} awaiting payment
            </p>
          </article>
        )}

        <article className="metric-card">
          <div className="metric-card__top">
            <span className="metric-label">Time to verified outcome</span>
            <span className="metric-icon metric-icon--teal">
              <Icon name="clock" size={15} />
            </span>
          </div>
          <p className="metric-value">{formatDurationMs(metrics.medianTimeToVerifyMs)}</p>
          <p className="muted">Median from failed attempt to verified write-back</p>
          <p className="metric-foot">
            First contact median {formatDurationMs(metrics.medianTimeToFirstContactMs)} ·{" "}
            {confirmed} confirmed intent{confirmed === 1 ? "" : "s"} ·{" "}
            {intents
              .filter(([state]) => state !== "confirmed")
              .map(([state, count]) => `${count} ${state}`)
              .join(" · ") || "no open intents"}
          </p>
        </article>
      </div>

      <RescueFlowMap metrics={metrics} />

      <div className="status-strip" role="list" aria-label="Pipeline status">
        <span className="status-strip__item status-strip__item--warn" role="listitem">
          <Icon name="alert" size={15} />
          <span>Awaiting ops</span>
          <strong>{metrics.awaitingOps}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>In progress</span>
          <strong>{metrics.active}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>Payment pending</span>
          <strong>{metrics.paymentPending}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>In takeover</span>
          <strong>{metrics.takeover}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>Reached ≤30 min</span>
          <strong>
            {metrics.reachedWithin30Min} · {formatPercent(metrics.reachWithin30MinRate)}
          </strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>Reminders sent</span>
          <strong>{metrics.reminders}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>Voice follow-ups</span>
          <strong>{metrics.voiceCalls}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>RTO confirmed</span>
          <strong>{metrics.rto}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>Opted out</span>
          <strong>{metrics.optedOut}</strong>
        </span>
        <span className="status-strip__item" role="listitem">
          <span>Closed politely</span>
          <strong>{metrics.closed}</strong>
        </span>
        <span className="status-strip__updated">Updated {new Date(generatedAt).toLocaleTimeString("en-IN")}</span>
      </div>
    </section>
  );
}
