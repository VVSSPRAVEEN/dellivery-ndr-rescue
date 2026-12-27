import { useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "./api";
import { Icon } from "./icons";
import { Modal } from "./Modal";
import type { PilotLoadResult } from "./types";

export function PilotModal({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: (result: PilotLoadResult) => void;
}) {
  const [awb, setAwb] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PilotLoadResult | null>(null);
  const [copied, setCopied] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || awb.trim() === "" || apiKey.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.pilotLoad(awb.trim(), apiKey.trim());
      setResult(created);
      onCreated(created);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Could not load this shipment from the TMS. Check the AWB and API key.",
      );
    } finally {
      setBusy(false);
    }
  };

  const chatUrl = result === null ? "" : `${window.location.origin}${result.chat_path}`;

  const copyLink = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(chatUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Modal
      title="Load a shipment from TMS"
      subtitle="Fetch a live NDR from the TMS and open a customer chat for it."
      onClose={onClose}
    >
      {result === null ? (
        <form className="modal-form" onSubmit={(event) => void submit(event)}>
          <label className="field">
            <span className="field__label">AWB number</span>
            <input
              type="text"
              value={awb}
              onChange={(event) => setAwb(event.target.value)}
              placeholder="Enter AWB number"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="characters"
              autoFocus
              required
              disabled={busy}
            />
          </label>
          <div className="field">
            <label className="field__label" htmlFor="pilot-tms-key">
              TMS API key
            </label>
            <span className="password-wrap">
              <input
                id="pilot-tms-key"
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="tms_…"
                autoComplete="off"
                spellCheck={false}
                required
                disabled={busy}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowKey((value) => !value)}
                aria-label={showKey ? "Hide API key" : "Show API key"}
              >
                {showKey ? "Hide" : "Show"}
              </button>
            </span>
          </div>
          <p className="form-note">
            <Icon name="shield" size={15} />
            <span>
              The key is encrypted at rest and never shown on the console. Each conversation uses
              its own key so TMS rate limits stay per shipment.
            </span>
          </p>
          {error === null ? null : (
            <p className="form-error" role="alert">
              <Icon name="alert" size={15} />
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={busy || awb.trim() === "" || apiKey.trim() === ""}
            >
              {busy ? (
                <>
                  <span className="spinner spinner--sm" /> Loading shipment…
                </>
              ) : (
                <>
                  <Icon name="truck" size={16} /> Load & start chat
                </>
              )}
            </button>
          </div>
        </form>
      ) : (
        <div className="pilot-success">
          <span className="pilot-success__icon">
            <Icon name="check" size={26} />
          </span>
          <h3>Chat is ready</h3>
          <p>
            Conversation <code>{result.conversation_id}</code> was created and the customer
            greeting is ready in the chat.
          </p>
          <div className="pilot-success__greeting">
            <span className="field__label">First message</span>
            <p>{result.greeting}</p>
          </div>
          <div className="pilot-success__link">
            <code>{result.chat_path}</code>
            <button type="button" className="icon-btn" onClick={() => void copyLink()} aria-label="Copy chat link">
              <Icon name={copied ? "check" : "copy"} size={16} />
            </button>
          </div>
          <div className="modal-actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Done
            </button>
            <a className="btn btn--primary" href={result.chat_path} target="_blank" rel="noreferrer">
              <Icon name="arrow" size={16} /> Open customer chat
            </a>
          </div>
        </div>
      )}
    </Modal>
  );
}
