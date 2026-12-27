import { formatPercent } from "./format";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import type { Metrics } from "./types";

interface FlowStep {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly note: string;
  readonly icon: IconName;
  readonly tone: "neutral" | "teal" | "accent" | "gold" | "success";
}

interface FlowQueue {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly note: string;
}

function shareOfTotal(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(1, count / total));
}

export function RescueFlowMap({ metrics }: { readonly metrics: Metrics }) {
  const confirmed = metrics.intentStates.confirmed ?? 0;
  const steps: readonly FlowStep[] = [
    {
      key: "loaded",
      label: "Loaded",
      count: metrics.total,
      note: "NDR conversations created",
      icon: "box",
      tone: "neutral",
    },
    {
      key: "greeted",
      label: "Greeted",
      count: metrics.contacted,
      note: "Opening message sent",
      icon: "chat",
      tone: "teal",
    },
    {
      key: "replied",
      label: "Replied",
      count: metrics.engaged,
      note: "Customer responded",
      icon: "send",
      tone: "accent",
    },
    {
      key: "rescued",
      label: "Rescued",
      count: metrics.rescued,
      note: "TMS-verified delivery plan",
      icon: "check",
      tone: "success",
    },
  ];
  const queues: readonly FlowQueue[] = [
    { key: "active", label: "In progress", count: metrics.active, note: "Contacted, still open" },
    {
      key: "payment_pending",
      label: "Payment pending",
      count: metrics.paymentPending,
      note: "Awaiting confirmed payment",
    },
    { key: "needs_ops", label: "Needs ops", count: metrics.awaitingOps, note: "Waiting for a human" },
    { key: "takeover", label: "Takeover", count: metrics.takeover, note: "Human has control" },
    { key: "reminders", label: "Reminders", count: metrics.reminders, note: "Follow-up sent" },
    { key: "rto", label: "RTO confirmed", count: metrics.rto, note: "Verified return" },
    { key: "opted_out", label: "Opted out", count: metrics.optedOut, note: "STOP honoured" },
    { key: "closed", label: "Closed politely", count: metrics.closed, note: "Resolved without rescue" },
  ];

  return (
    <section className="flow-map" aria-label="Rescue flow at a glance">
      <header className="flow-map__head">
        <div>
          <p className="eyebrow">Pipeline map</p>
          <h2>Rescue flow at a glance</h2>
          <p className="flow-map__lede">
            How NDR conversations move from first contact to a delivery plan the courier system has
            verified.
          </p>
        </div>
        <span className="flow-map__snapshot">Live snapshot</span>
      </header>

      <ol className="flow-steps">
        {steps.map((step) => {
          const share = shareOfTotal(step.count, metrics.total);
          return (
            <li key={step.key} className={`flow-step flow-step--${step.tone}`}>
              <div className="flow-step__top">
                <span className="flow-step__icon" aria-hidden="true">
                  <Icon name={step.icon} size={16} />
                </span>
                <span className="flow-step__label">{step.label}</span>
              </div>
              <div className="flow-step__value-row">
                <strong>{step.count}</strong>
                <span>{formatPercent(share)} of loaded</span>
              </div>
              <div
                className="flow-step__bar"
                role="progressbar"
                aria-label={`${step.label}: ${step.count} of ${metrics.total} loaded`}
                aria-valuemin={0}
                aria-valuemax={metrics.total}
                aria-valuenow={step.count}
              >
                <span style={{ width: `${share * 100}%` }} />
              </div>
              <p className="flow-step__note">{step.note}</p>
            </li>
          );
        })}
      </ol>

      <div className="flow-queues" aria-label="Operational queues and side exits">
        <span className="flow-queues__label">Side exits &amp; live queues</span>
        <ul className="flow-queues__list">
          {queues.map((queue) => (
            <li key={queue.key} className="flow-queue">
              <span className="flow-queue__label">{queue.label}</span>
              <strong>{queue.count}</strong>
              <small>{queue.note}</small>
            </li>
          ))}
        </ul>
      </div>

      <p className="flow-map__foot">
        Only a TMS-verified reattempt, address update, or prepaid conversion counts as rescued ({confirmed}{" "}
        confirmed write-back{confirmed === 1 ? "" : "s"} so far; one chat can need more than one write).
        RTO is a verified outcome, not a rescue. Operational queues can overlap, so side-exit counts
        are not additive.
      </p>
    </section>
  );
}
