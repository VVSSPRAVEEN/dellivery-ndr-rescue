import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "./api";
import { actionLabel, languageLabel } from "./format";
import { Icon } from "./icons";
import { Modal } from "./Modal";
import type { BrandAction, BrandConfig, Language, Tone } from "./types";

const ACTIONS: readonly BrandAction[] = ["reattempt", "address_update", "prepaid", "rto"];
const LANGUAGES: readonly Language[] = ["en", "hi", "hinglish", "ta"];
const TONES: readonly Tone[] = ["friendly", "formal", "playful"];
const TONE_HINT: Readonly<Record<Tone, string>> = {
  friendly: "Warm, plain language with a helpful tone.",
  formal: "Polished and respectful for premium brands.",
  playful: "Lighter, upbeat replies without overpromising.",
};

export function BrandRulesPanel({
  brands,
  readOnly = false,
  onClose,
  onSaved,
}: {
  readonly brands: readonly BrandConfig[];
  readonly readOnly?: boolean;
  readonly onClose: () => void;
  readonly onSaved: (brand: BrandConfig) => void;
}) {
  const [selectedBrand, setSelectedBrand] = useState<string>("");
  const [displayName, setDisplayName] = useState("");
  const [tone, setTone] = useState<Tone>("friendly");
  const [allowed, setAllowed] = useState<readonly BrandAction[]>(ACTIONS);
  const [languages, setLanguages] = useState<readonly Language[]>(LANGUAGES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const locked = busy || readOnly;

  const applyBrand = (brand: BrandConfig): void => {
    setSelectedBrand(brand.brand);
    setDisplayName(brand.displayName);
    setTone(brand.tone);
    setAllowed(brand.allowedActions);
    setLanguages(brand.languages);
    setError(null);
    setSaved(false);
  };

  useEffect(() => {
    if (selectedBrand !== "") return;
    const first = brands[0];
    if (first !== undefined) applyBrand(first);
  }, [brands, selectedBrand]);

  const chooseBrand = (brand: BrandConfig): void => {
    applyBrand(brand);
  };

  const toggleAction = (action: BrandAction): void => {
    setSaved(false);
    setAllowed((current) =>
      current.includes(action) ? current.filter((item) => item !== action) : [...current, action],
    );
  };

  const toggleLanguage = (language: Language): void => {
    setSaved(false);
    setLanguages((current) =>
      current.includes(language) ? current.filter((item) => item !== language) : [...current, language],
    );
  };

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (locked || selectedBrand === "" || displayName.trim() === "" || languages.length === 0) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await api.saveBrand(selectedBrand, {
        displayName: displayName.trim(),
        tone,
        allowedActions: ACTIONS.filter((action) => allowed.includes(action)),
        languages: LANGUAGES.filter((language) => languages.includes(language)),
      });
      setSaved(true);
      onSaved(result.brand);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not save brand rules. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const current = brands.find((brand) => brand.brand === selectedBrand);

  return (
    <Modal
      title="Brand rules"
      subtitle={
        readOnly
          ? "View what the assistant may do for each brand. Editing is limited to admins."
          : "Control what the assistant may do for each brand."
      }
      onClose={onClose}
      wide
    >
      {brands.length === 0 ? (
        <p className="empty-inline">No brands are configured yet. Load a shipment from TMS first.</p>
      ) : (
        <div className="brand-panel">
          {readOnly ? (
            <p className="readonly-note brand-panel__note">
              <Icon name="shield" size={15} />
              Read-only view. Only admins can change brand rules.
            </p>
          ) : null}
          <nav className="brand-panel__list" aria-label="Brands">
            {brands.map((brand) => (
              <button
                key={brand.brand}
                type="button"
                className={`brand-chip${selectedBrand === brand.brand ? " brand-chip--active" : ""}`}
                onClick={() => chooseBrand(brand)}
                disabled={busy}
              >
                <span className="brand-chip__dot" aria-hidden="true">
                  {brand.displayName.charAt(0).toUpperCase()}
                </span>
                <span>
                  <strong>{brand.displayName}</strong>
                  <small>{brand.brand}</small>
                </span>
              </button>
            ))}
          </nav>

          <form className="brand-form" onSubmit={(event) => void save(event)}>
            <div className="brand-form__head">
              <div>
                <p className="eyebrow">Editing brand</p>
                <h3>{current?.displayName ?? selectedBrand}</h3>
              </div>
              <span className="mini-tag">{selectedBrand}</span>
            </div>

            <label className="field">
              <span className="field__label">Display name shown to customers</span>
              <input
                type="text"
                value={displayName}
                maxLength={80}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setSaved(false);
                }}
                disabled={locked}
                required
              />
            </label>

            <fieldset className="field-group">
              <legend className="field__label">Reply tone</legend>
              <div className="choice-row">
                {TONES.map((option) => (
                  <label
                    key={option}
                    className={`choice-card${tone === option ? " choice-card--active" : ""}`}
                  >
                    <input
                      type="radio"
                      name="tone"
                      value={option}
                      checked={tone === option}
                      onChange={() => {
                        setTone(option);
                        setSaved(false);
                      }}
                      disabled={locked}
                    />
                    <span>
                      <strong>{actionLabel(option)}</strong>
                      <small>{TONE_HINT[option]}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="field-group">
              <legend className="field__label">Allowed write actions</legend>
              <p className="field__hint">
                Disabled actions stay in the conversation flow as handoffs instead of TMS writes.
              </p>
              <div className="check-grid">
                {ACTIONS.map((action) => (
                  <label key={action} className="check-card">
                    <input
                      type="checkbox"
                      checked={allowed.includes(action)}
                      onChange={() => toggleAction(action)}
                      disabled={locked}
                    />
                    <span>
                      <strong>{actionLabel(action)}</strong>
                      <small>
                        {action === "reattempt"
                          ? "Reschedule delivery date and slot"
                          : action === "address_update"
                            ? "Validate and update delivery address"
                            : action === "prepaid"
                              ? "Send prepaid conversion link"
                              : "Confirm return to origin"}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="field-group">
              <legend className="field__label">Supported languages</legend>
              <div className="check-grid check-grid--compact">
                {LANGUAGES.map((language) => (
                  <label key={language} className="check-card check-card--inline">
                    <input
                      type="checkbox"
                      checked={languages.includes(language)}
                      onChange={() => toggleLanguage(language)}
                      disabled={locked}
                    />
                    <span>
                      <strong>{languageLabel(language)}</strong>
                      <small>{language.toUpperCase()}</small>
                    </span>
                  </label>
                ))}
              </div>
              {languages.length === 0 ? (
                <p className="form-error form-error--soft">
                  <Icon name="alert" size={14} /> Keep at least one language enabled.
                </p>
              ) : null}
            </fieldset>

            {error === null ? null : (
              <p className="form-error" role="alert">
                <Icon name="alert" size={15} />
                {error}
              </p>
            )}
            {saved ? (
              <p className="form-success" role="status">
                <Icon name="check" size={15} /> Brand rules saved. New conversations use them
                immediately.
              </p>
            ) : null}

            <div className="modal-actions">
              <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
                {readOnly ? "Close" : "Cancel"}
              </button>
              {readOnly ? null : (
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={busy || displayName.trim() === "" || languages.length === 0}
                >
                  {busy ? (
                    <>
                      <span className="spinner spinner--sm" /> Saving…
                    </>
                  ) : (
                    <>
                      <Icon name="check" size={16} /> Save rules
                    </>
                  )}
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </Modal>
  );
}
