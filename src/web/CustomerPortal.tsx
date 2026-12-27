import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "./api";
import { ChatPage } from "./ChatPage";
import { BrandMark, Icon } from "./icons";

type AuthState = "checking" | "out" | "in";

function CustomerLogin({ onSuccess }: { readonly onSuccess: () => void }) {
  const [awb, setAwb] = useState("");
  const [phone, setPhone] = useState("");
  const [showPhone, setShowPhone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || awb.trim() === "" || phone.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      await api.customerLogin(awb.trim(), phone.trim());
      onSuccess();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Could not open this delivery chat. Check your AWB and phone number.",
      );
      setPhone("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <section className="login-art" aria-hidden="true">
        <BrandMark inverse />
        <div className="login-art__body">
          <p className="eyebrow eyebrow--light">Delivery support</p>
          <h1>A failed delivery is a knock we can still save.</h1>
          <p>
            Sign in to see your delivery options in your language and choose what works for you.
            Nothing changes on your shipment until you confirm it.
          </p>
          <ul className="login-art__list">
            <li>
              <span>
                <Icon name="chat" size={17} />
              </span>
              <div>
                <strong>One conversation, every channel</strong>
                <small>Your web chat and WhatsApp messages stay in the same thread.</small>
              </div>
            </li>
            <li>
              <span>
                <Icon name="truck" size={17} />
              </span>
              <div>
                <strong>Choose a new delivery plan</strong>
                <small>Another attempt, a corrected address, or prepaid — you decide.</small>
              </div>
            </li>
            <li>
              <span>
                <Icon name="shield" size={17} />
              </span>
              <div>
                <strong>Confirmed before it changes</strong>
                <small>The courier verifies every saved change before we call it done.</small>
              </div>
            </li>
          </ul>
        </div>
        <p className="login-art__foot">Dellivery NDR Rescue · customer support</p>
      </section>

      <main className="login-stage">
        <form className="login-card" onSubmit={(event) => void submit(event)}>
          <div className="login-card__mark">
            <BrandMark />
          </div>
          <p className="eyebrow">Customer sign in</p>
          <h2>Open your delivery chat</h2>
          <p className="login-card__lede">
            Use your AWB number as your ID and the phone number registered on the order as your
            password.
          </p>
          <div className="field">
            <label className="field__label" htmlFor="customer-awb">
              AWB number
            </label>
            <input
              id="customer-awb"
              type="text"
              name="awb"
              autoComplete="username"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="Enter your AWB number"
              value={awb}
              onChange={(event) => setAwb(event.target.value)}
              autoFocus
              required
              disabled={busy}
              aria-invalid={error !== null}
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="customer-phone">
              Phone number (password)
            </label>
            <span className="password-wrap">
              <input
                id="customer-phone"
                type={showPhone ? "text" : "password"}
                name="phone"
                inputMode="tel"
                autoComplete="current-password"
                placeholder="10-digit registered mobile number"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                required
                disabled={busy}
                aria-invalid={error !== null}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPhone((value) => !value)}
                aria-label={showPhone ? "Hide phone number" : "Show phone number"}
              >
                {showPhone ? "Hide" : "Show"}
              </button>
            </span>
          </div>
          {error === null ? null : (
            <p className="form-error" role="alert">
              <Icon name="alert" size={15} />
              {error}
            </p>
          )}
          <button
            type="submit"
            className="btn btn--primary btn--block btn--lg"
            disabled={busy || awb.trim() === "" || phone.trim() === ""}
          >
            {busy ? "Signing in…" : "Open my chat"}
            {busy ? null : <Icon name="arrow" size={17} />}
          </button>
          <p className="login-card__note">
            <Icon name="shield" size={14} /> Your AWB and registered phone number verify this
            delivery.
          </p>
          <p className="login-card__note">
            <a href="/">Back to home</a> · <a href="/ops">Operations console</a>
          </p>
        </form>
      </main>
    </div>
  );
}

export function CustomerPortal() {
  const [auth, setAuth] = useState<AuthState>("checking");

  useEffect(() => {
    let active = true;
    api
      .chatMe()
      .then(() => {
        if (active) setAuth("in");
      })
      .catch(() => {
        if (active) setAuth("out");
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = useCallback(() => {
    void api
      .customerLogout()
      .catch(() => undefined)
      .finally(() => setAuth("out"));
  }, []);

  if (auth === "checking") {
    return (
      <div className="page-loader" role="status" aria-live="polite">
        <BrandMark />
        <span className="spinner spinner--lg" aria-hidden="true" />
        <p>Checking your chat session…</p>
      </div>
    );
  }

  if (auth === "out") {
    return <CustomerLogin onSuccess={() => setAuth("in")} />;
  }

  return <ChatPage onLogout={handleLogout} />;
}
