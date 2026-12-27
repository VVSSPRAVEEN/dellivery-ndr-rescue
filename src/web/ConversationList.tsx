import { useEffect, useMemo, useState } from "react";
import {
  LANGUAGE_LABELS,
  STATUS_OPTIONS,
  actionLabel,
  formatRelative,
  languageLabel,
  previewText,
  senderLabel,
  statusMeta,
} from "./format";
import { Icon } from "./icons";
import type { ConversationFilterState, ConversationSummary } from "./types";

const ACTION_FILTERS = [
  "reattempt",
  "address_update",
  "prepaid",
  "rto",
  "opt_out",
  "no_reply",
  "redirect",
  "no_promise",
  "close_politely",
] as const;

export function ConversationList({
  items,
  total,
  limit,
  offset,
  filters,
  brands,
  loading,
  selectedId,
  onFiltersChange,
  onOffsetChange,
  onSelect,
}: {
  readonly items: readonly ConversationSummary[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly filters: ConversationFilterState;
  readonly brands: readonly string[];
  readonly loading: boolean;
  readonly selectedId: string | null;
  readonly onFiltersChange: (patch: Partial<ConversationFilterState>) => void;
  readonly onOffsetChange: (offset: number) => void;
  readonly onSelect: (id: string) => void;
}) {
  const [queryText, setQueryText] = useState(filters.q);

  useEffect(() => {
    setQueryText(filters.q);
  }, [filters.q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (queryText !== filters.q) onFiltersChange({ q: queryText });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [queryText, filters.q, onFiltersChange]);

  const activeFilters = useMemo(() => {
    let count = 0;
    if (filters.status !== "") count += 1;
    if (filters.language !== "") count += 1;
    if (filters.action !== "") count += 1;
    if (filters.brand !== "") count += 1;
    if (filters.awaitingOps) count += 1;
    if (filters.q.trim() !== "") count += 1;
    return count;
  }, [filters]);

  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + items.length);
  const canPrev = offset > 0;
  const canNext = offset + limit < total;

  const clearFilters = (): void => {
    setQueryText("");
    onFiltersChange({
      status: "",
      language: "",
      action: "",
      brand: "",
      awaitingOps: false,
      q: "",
    });
    onOffsetChange(0);
  };

  return (
    <section className="panel conv-panel" aria-label="Conversations">
      <header className="conv-panel__head">
        <div>
          <p className="eyebrow">Queue</p>
          <h2>
            Conversations <span className="count-chip">{total}</span>
          </h2>
        </div>
        <div className="conv-panel__head-actions">
          {activeFilters > 0 ? (
            <button type="button" className="text-btn" onClick={clearFilters}>
              Clear {activeFilters > 1 ? `(${activeFilters})` : ""}
            </button>
          ) : null}
          {loading ? <span className="spinner" aria-label="Refreshing conversations" /> : null}
        </div>
      </header>

      <div className="filters">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="sr-only">Search customer, AWB, or conversation</span>
          <input
            type="search"
            placeholder="Search name, AWB, or message…"
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
          />
        </label>
        <div className="filter-row">
          <label className="filter-select">
            <span className="sr-only">Filter by status</span>
            <select
              value={filters.status}
              onChange={(event) => {
                onFiltersChange({ status: event.target.value });
                onOffsetChange(0);
              }}
            >
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map((status) => (
                <option key={status} value={status}>
                  {statusMeta(status).label}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-select">
            <span className="sr-only">Filter by language</span>
            <select
              value={filters.language}
              onChange={(event) => {
                onFiltersChange({ language: event.target.value });
                onOffsetChange(0);
              }}
            >
              <option value="">All languages</option>
              {Object.entries(LANGUAGE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-select">
            <span className="sr-only">Filter by intent or action</span>
            <select
              value={filters.action}
              onChange={(event) => {
                onFiltersChange({ action: event.target.value });
                onOffsetChange(0);
              }}
            >
              <option value="">All actions</option>
              {ACTION_FILTERS.map((action) => (
                <option key={action} value={action}>
                  {actionLabel(action)}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-select">
            <span className="sr-only">Filter by brand</span>
            <select
              value={filters.brand}
              onChange={(event) => {
                onFiltersChange({ brand: event.target.value });
                onOffsetChange(0);
              }}
            >
              <option value="">All brands</option>
              {brands.map((brand) => (
                <option key={brand} value={brand}>
                  {brand}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="toggle-chip">
          <input
            type="checkbox"
            checked={filters.awaitingOps}
            onChange={(event) => {
              onFiltersChange({ awaitingOps: event.target.checked });
              onOffsetChange(0);
            }}
          />
          <span className="toggle-chip__track" aria-hidden="true">
            <span className="toggle-chip__thumb" />
          </span>
          Awaiting ops only
        </label>
      </div>

      <div className="conv-list">
        {items.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name={loading ? "refresh" : "search"} size={22} />
            </span>
            <h3>{loading ? "Loading conversations…" : "No conversations match"}</h3>
            <p>
              {activeFilters > 0
                ? "Try clearing a filter or searching for a different AWB."
                : "Load a shipment from TMS to start rescuing failed deliveries."}
            </p>
            {activeFilters > 0 ? (
              <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>
                Clear all filters
              </button>
            ) : null}
          </div>
        ) : (
          items.map((item) => {
            const meta = statusMeta(item.status);
            const initials = (item.customerName ?? item.awb)
              .split(/\s+/)
              .slice(0, 2)
              .map((part) => part.charAt(0).toUpperCase())
              .join("");
            return (
              <button
                key={item.id}
                type="button"
                className={`conv-item${selectedId === item.id ? " conv-item--active" : ""}`}
                onClick={() => onSelect(item.id)}
                aria-pressed={selectedId === item.id}
              >
                <span className={`avatar avatar--${meta.tone}`} aria-hidden="true">
                  {initials || "?"}
                </span>
                <span className="conv-item__body">
                  <span className="conv-item__top">
                    <strong className="conv-item__name">{item.customerName ?? "Unknown customer"}</strong>
                    <span className={`badge badge--${meta.tone}`}>{meta.label}</span>
                  </span>
                  <span className="conv-item__meta">
                    <span className="mono">{item.awb}</span>
                    {item.customerPhone === undefined || item.customerPhone === "" ? null : (
                      <>
                        <span className="dot-sep" />
                        <span className="mono">{item.customerPhone}</span>
                      </>
                    )}
                    <span className="dot-sep" />
                    <span>{item.brand}</span>
                    <span className="dot-sep" />
                    <span>{languageLabel(item.language)}</span>
                  </span>
                  <span className="conv-item__preview">
                    {item.preview.sender === null ? null : (
                      <em>{senderLabel(item.preview.sender)}: </em>
                    )}
                    {previewText(item.preview.body)}
                  </span>
                  <span className="conv-item__foot">
                    <span className="conv-item__tags">
                      {item.takeover ? (
                        <span className="mini-tag mini-tag--teal">Takeover</span>
                      ) : item.needsOps ? (
                        <span className="mini-tag mini-tag--warn">Needs ops</span>
                      ) : item.pendingAction === null ? null : (
                        <span className="mini-tag">{actionLabel(item.pendingAction)}</span>
                      )}
                      {item.outcomeAction === null ? null : (
                        <span className="mini-tag mini-tag--success">
                          {actionLabel(item.outcomeAction)}
                        </span>
                      )}
                    </span>
                    <span className="conv-item__time">
                      {formatRelative(item.lastMessageAt ?? item.updatedAt)}
                    </span>
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>

      <footer className="conv-panel__foot">
        <span>
          {from}–{to} of {total}
        </span>
        <div className="pager">
          <button
            type="button"
            className="icon-btn"
            disabled={!canPrev}
            onClick={() => onOffsetChange(Math.max(0, offset - limit))}
            aria-label="Previous page"
          >
            <Icon name="chevron" size={16} className="flip-x" />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!canNext}
            onClick={() => onOffsetChange(offset + limit)}
            aria-label="Next page"
          >
            <Icon name="chevron" size={16} />
          </button>
        </div>
      </footer>
    </section>
  );
}
