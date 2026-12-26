import { useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "./api";
import { BrandMark, Icon } from "./icons";
import type { OpsUser } from "./types";

export function OpsLogin({ onSuccess }: { readonly onSuccess: (user: OpsUser) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || username.trim() === "" || password === "") return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.login(username.trim(), password);
      onSuccess(result.user);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not sign in. Please try again.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <section className="login-art" aria-hidden="true">
        <BrandMark inverse />
        <div className="login-art__body">
          <p className="eyebrow eyebrow--light">Operations console</p>
          <h1>Every failed delivery is a knock we can still save.</h1>
          <p>
            Watch conversations move in real time, step in when a customer needs a human, and see
            which promises turned into confirmed delivery plans.
          </p>
          <ul className="login-art__list">
            <li>
              <span>
                <Icon name="chat" size={17} />
              </span>
              <div>
                <strong>See the whole conversation</strong>
                <small>Language, intent, and every reply in one thread.</small>
              </div>
            </li>
            <li>
              <span>
                <Icon name="shield" size={17} />
              </span>
              <div>
                <strong>Trust what is confirmed</strong>
                <small>Rescued means the TMS verified the change — nothing less.</small>
              </div>
            </li>
            <li>
              <span>
                <Icon name="users" size={17} />
              </span>
              <div>
                <strong>Step in without losing context</strong>
                <small>Take over any chat, or return it to the assistant.</small>
              </div>
            </li>
          </ul>
        </div>
        <p className="login-art__foot">Dellivery NDR Rescue · internal tool</p>
      </section>

      <main className="login-stage">
        <form className="login-card" onSubmit={(event) => void submit(event)}>
          <div className="login-card__mark">
            <BrandMark />
          </div>
          <p className="eyebrow">Ops sign in</p>
          <h2>Welcome back</h2>
          <p className="login-card__lede">
            Sign in with your team account. What you can see and change depends on your role.
          </p>
          <div className="field">
            <label className="field__label" htmlFor="ops-username">
              Username
            </label>
            <input
              id="ops-username"
              type="text"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="agent, supervisor, or admin"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoFocus
              required
              disabled={busy}
              aria-invalid={error !== null}
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="ops-password">
              Password
            </label>
            <span className="password-wrap">
              <input
                id="ops-password"
                type={show ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                placeholder="Enter password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                disabled={busy}
                aria-invalid={error !== null}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShow((value) => !value)}
                aria-label={show ? "Hide password" : "Show password"}
              >
                {show ? "Hide" : "Show"}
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
            disabled={busy || username.trim() === "" || password === ""}
          >
            {busy ? "Signing in…" : "Open console"}
            {busy ? null : <Icon name="arrow" size={17} />}
          </button>
          <p className="login-card__note">
            <Icon name="shield" size={14} /> Session is stored in a secure, HTTP-only cookie.
          </p>
        </form>
      </main>
    </div>
  );
}
