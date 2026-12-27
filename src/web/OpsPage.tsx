import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "./api";
import { BrandRulesPanel } from "./BrandRulesPanel";
import { ConversationDetailPanel } from "./ConversationDetail";
import { ConversationList } from "./ConversationList";
import { MetricsPanel } from "./MetricsPanel";
import { OpsLogin } from "./OpsLogin";
import { PilotModal } from "./PilotModal";
import { BrandMark, Icon } from "./icons";
import type {
  BrandConfig,
  ConversationDetail,
  ConversationFilterState,
  ConversationListResponse,
  Metrics,
  OpsCapability,
  OpsUser,
  PilotLoadResult,
} from "./types";

const LIMIT = 25;

const INITIAL_FILTERS: ConversationFilterState = {
  status: "",
  language: "",
  action: "",
  brand: "",
  awaitingOps: false,
  q: "",
};

type AuthState = "checking" | "out" | "in";
type ToastKind = "ok" | "error" | "info";

interface ToastState {
  readonly kind: ToastKind;
  readonly text: string;
  readonly link?: { readonly label: string; readonly href: string };
}

function displayApiError(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

export function OpsPage() {
  const [auth, setAuth] = useState<AuthState>("checking");
  const [user, setUser] = useState<OpsUser | null>(null);

  useEffect(() => {
    let active = true;
    api
      .me()
      .then((result) => {
        if (!active) return;
        if (result.authenticated && result.user !== undefined) {
          setUser(result.user);
          setAuth("in");
        } else {
          setUser(null);
          setAuth("out");
        }
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setAuth("out");
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSuccess = useCallback((nextUser: OpsUser) => {
    setUser(nextUser);
    setAuth("in");
  }, []);

  const handleUnauthorized = useCallback(() => {
    setUser(null);
    setAuth("out");
  }, []);

  const handleLogout = useCallback(() => {
    void api
      .logout()
      .catch(() => undefined)
      .finally(() => {
        setUser(null);
        setAuth("out");
      });
  }, []);

  if (auth === "checking") {
    return (
      <div className="page-loader" role="status" aria-live="polite">
        <BrandMark />
        <span className="spinner spinner--lg" aria-hidden="true" />
        <p>Checking your session…</p>
      </div>
    );
  }

  if (auth === "out" || user === null) {
    return <OpsLogin onSuccess={handleSuccess} />;
  }

  return (
    <OpsWorkspace user={user} onUnauthorized={handleUnauthorized} onLogout={handleLogout} />
  );
}

function OpsWorkspace({
  user,
  onUnauthorized,
  onLogout,
}: {
  readonly user: OpsUser;
  readonly onUnauthorized: () => void;
  readonly onLogout: () => void;
}) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [generatedAt, setGeneratedAt] = useState<string>("");
  const [brands, setBrands] = useState<readonly BrandConfig[]>([]);
  const [list, setList] = useState<ConversationListResponse>({
    items: [],
    total: 0,
    limit: LIMIT,
    offset: 0,
  });
  const [filters, setFilters] = useState<ConversationFilterState>(INITIAL_FILTERS);
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [tick, setTick] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [modal, setModal] = useState<"pilot" | "brands" | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const can = useCallback(
    (capability: OpsCapability): boolean => user.capabilities.includes(capability),
    [user.capabilities],
  );

  const notify = useCallback(
    (kind: ToastKind, text: string, link?: { readonly label: string; readonly href: string }): void => {
      setToast(link === undefined ? { kind, text } : { kind, text, link });
    },
    [],
  );

  const handleError = useCallback(
    (error: unknown, fallback: string): void => {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      notify("error", displayApiError(error, fallback));
    },
    [notify, onUnauthorized],
  );

  const reload = useCallback((): void => {
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (toast === null) return undefined;
    const timer = window.setTimeout(() => setToast(null), toast.kind === "error" ? 7000 : 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let active = true;
    Promise.all([api.metrics(), api.brands()])
      .then(([metricResult, brandResult]) => {
        if (!active) return;
        setMetrics(metricResult.metrics);
        setGeneratedAt(metricResult.generatedAt);
        setBrands(brandResult.items);
      })
      .catch((error: unknown) => {
        if (active) handleError(error, "Could not refresh the overview. Try again.");
      });
    return () => {
      active = false;
    };
  }, [tick, handleError]);

  useEffect(() => {
    let active = true;
    setLoadingList(true);
    api
      .conversations(filters, LIMIT, offset)
      .then((result) => {
        if (!active) return;
        setList(result);
        setSelectedId((previous) => {
          if (previous !== null && result.items.some((item) => item.id === previous)) return previous;
          return result.items[0]?.id ?? null;
        });
      })
      .catch((error: unknown) => {
        if (active) handleError(error, "Could not load conversations. Try again.");
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => {
      active = false;
    };
  }, [filters, offset, tick, handleError]);

  useEffect(() => {
    if (selectedId === null) {
      setDetail(null);
      return undefined;
    }
    let active = true;
    setLoadingDetail(true);
    api
      .conversation(selectedId)
      .then((result) => {
        if (active) setDetail(result);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ApiError && error.status === 401) {
          onUnauthorized();
          return;
        }
        setDetail((previous) => (previous?.id === selectedId ? previous : null));
        handleError(error, "Could not load this conversation.");
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [selectedId, tick, handleError, onUnauthorized]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && modal === null) reload();
    }, 25000);
    return () => window.clearInterval(timer);
  }, [modal, reload]);

  const updateFilters = (patch: Partial<ConversationFilterState>): void => {
    setFilters((previous) => ({ ...previous, ...patch }));
    setOffset(0);
  };

  const changeOffset = (next: number): void => {
    setOffset(Math.max(0, next));
  };

  const runTakeover = useCallback(
    async (text: string): Promise<boolean> => {
      if (selectedId === null) return false;
      setBusyAction("takeover");
      try {
        const updated = await api.takeover(selectedId, text);
        setDetail(updated);
        notify("ok", "Reply sent. You have control of this chat.");
        reload();
        return true;
      } catch (error) {
        handleError(error, "Could not send your reply. Please try again.");
        return false;
      } finally {
        setBusyAction(null);
      }
    },
    [selectedId, notify, reload, handleError],
  );

  const runFlag = useCallback(
    async (flag: boolean): Promise<void> => {
      if (selectedId === null) return;
      setBusyAction("flag");
      try {
        const updated = await api.flag(selectedId, flag);
        setDetail(updated);
        notify("ok", flag ? "Flagged for ops. Automation is paused." : "Returned to automation.");
        reload();
      } catch (error) {
        handleError(error, "Could not update the ops flag.");
      } finally {
        setBusyAction(null);
      }
    },
    [selectedId, notify, reload, handleError],
  );

  const runRelease = useCallback(async (): Promise<void> => {
    if (selectedId === null) return;
    setBusyAction("release");
    try {
      const updated = await api.release(selectedId);
      setDetail(updated);
      notify("ok", "Released to automation.");
      reload();
    } catch (error) {
      handleError(error, "Could not release this conversation.");
    } finally {
      setBusyAction(null);
    }
  }, [selectedId, notify, reload, handleError]);

  const handlePilotCreated = (result: PilotLoadResult): void => {
    setFilters(INITIAL_FILTERS);
    setOffset(0);
    setSelectedId(result.conversation_id);
    notify("ok", `Conversation ${result.conversation_id} is ready.`, {
      label: "Open customer chat",
      href: result.chat_path,
    });
    reload();
  };

  const handleBrandSaved = (updated: BrandConfig): void => {
    setBrands((previous) => {
      const existing = previous.some((brand) => brand.brand === updated.brand);
      const next = existing
        ? previous.map((brand) => (brand.brand === updated.brand ? updated : brand))
        : [...previous, updated];
      return [...next].sort((a, b) => a.displayName.localeCompare(b.displayName));
    });
    notify("ok", `${updated.displayName} rules saved.`);
    reload();
  };

  const selectedDetail = detail !== null && detail.id === selectedId ? detail : null;

  return (
    <div className="ops-page">
      <header className="ops-topbar">
        <div className="ops-topbar__brand">
          <a href="/" className="ops-topbar__logo" aria-label="Dellivery home">
            <BrandMark inverse compact />
          </a>
          <span className="ops-topbar__divider" aria-hidden="true" />
          <div className="ops-topbar__title">
            <strong>Rescue console</strong>
            <span>Operations</span>
          </div>
        </div>
        <div className="ops-topbar__actions">
          <button
            type="button"
            className="top-btn top-btn--icon"
            onClick={reload}
            disabled={loadingList}
            title="Refresh data"
            aria-label="Refresh data"
          >
            <Icon name="refresh" size={17} className={loadingList ? "spin" : ""} />
          </button>
          {can("brand:read") ? (
            <button
              type="button"
              className="top-btn"
              onClick={() => setModal("brands")}
              title="Brand rules"
              aria-label="Brand rules"
            >
              <Icon name="sliders" size={16} />
              <span>Brand rules</span>
            </button>
          ) : null}
          {can("pilot:load") ? (
            <button
              type="button"
              className="btn btn--accent btn--sm"
              onClick={() => setModal("pilot")}
            >
              <Icon name="truck" size={15} />
              Load NDR
            </button>
          ) : null}
          <span className="ops-topbar__divider ops-topbar__divider--last" aria-hidden="true" />
          <div className="ops-user" title={`${user.displayName} · ${user.roleLabel}`}>
            <span className="ops-user__avatar" aria-hidden="true">
              {initialsOf(user.displayName)}
            </span>
            <span className="ops-user__meta">
              <strong>{user.displayName}</strong>
              <small>{user.roleLabel}</small>
            </span>
          </div>
          <button type="button" className="top-btn top-btn--icon" onClick={onLogout} title="Sign out" aria-label="Sign out">
            <Icon name="logout" size={17} />
          </button>
        </div>
      </header>

      <main className="ops-main">
        <div className="ops-heading">
          <div>
            <p className="eyebrow">Today at a glance</p>
            <h1>Delivery rescue overview</h1>
            <p className="ops-heading__lede">
              A rescue only counts once the courier system confirms it. Flag a chat whenever a
              customer needs a person.
            </p>
          </div>
          <div className="ops-heading__legend">
            <span className="legend-pill">
              <span className="presence-dot presence-dot--live" /> Auto-refreshes every 25s
            </span>
          </div>
        </div>

        {metrics === null ? (
          <div className="metrics-skeleton" aria-busy="true" aria-label="Loading metrics">
            <div className="skeleton skeleton--metric" />
            <div className="skeleton skeleton--metric" />
            <div className="skeleton skeleton--metric" />
            <div className="skeleton skeleton--metric" />
          </div>
        ) : (
          <MetricsPanel metrics={metrics} generatedAt={generatedAt} />
        )}

        <div className="ops-layout">
          <ConversationList
            items={list.items}
            total={list.total}
            limit={LIMIT}
            offset={offset}
            filters={filters}
            brands={brands.map((brand) => brand.brand)}
            loading={loadingList}
            selectedId={selectedId}
            onFiltersChange={updateFilters}
            onOffsetChange={changeOffset}
            onSelect={setSelectedId}
          />
          <ConversationDetailPanel
            detail={selectedDetail}
            loading={loadingDetail}
            busyAction={busyAction}
            capabilities={user.capabilities}
            actorName={user.displayName}
            onTakeover={runTakeover}
            onFlag={runFlag}
            onRelease={runRelease}
            onReload={reload}
          />
        </div>
      </main>

      {toast === null ? null : (
        <div
          className={`toast toast--${toast.kind}`}
          role={toast.kind === "error" ? "alert" : "status"}
        >
          <span className="toast__icon">
            <Icon name={toast.kind === "error" ? "alert" : toast.kind === "ok" ? "check" : "spark"} size={16} />
          </span>
          <div className="toast__body">
            <p>{toast.text}</p>
            {toast.link === undefined ? null : (
              <a href={toast.link.href} target="_blank" rel="noreferrer">
                {toast.link.label} <Icon name="arrow" size={13} />
              </a>
            )}
          </div>
          <button type="button" className="toast__close" onClick={() => setToast(null)} aria-label="Dismiss notification">
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {modal === "pilot" ? (
        <PilotModal onClose={() => setModal(null)} onCreated={handlePilotCreated} />
      ) : null}
      {modal === "brands" ? (
        <BrandRulesPanel
          brands={brands}
          readOnly={!can("brand:write")}
          onClose={() => setModal(null)}
          onSaved={handleBrandSaved}
        />
      ) : null}
    </div>
  );
}
