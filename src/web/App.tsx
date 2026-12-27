import { useEffect, useState } from "react";
import { ChatPage } from "./ChatPage";
import { CustomerPortal } from "./CustomerPortal";
import { BrandMark, Icon } from "./icons";
import { LandingPage } from "./LandingPage";
import { OpsPage } from "./OpsPage";

function usePathname(): string {
  const [pathname, setPathname] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = (): void => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return pathname;
}

function NotFoundPage() {
  return (
    <div className="chat-page chat-page--error">
      <main className="chat-error-card">
        <BrandMark />
        <div className="chat-error-card__icon">
          <Icon name="box" size={26} />
        </div>
        <h1>This page took a different route</h1>
        <p>The link may be mistyped, or the page has moved.</p>
        <div className="not-found__actions">
          <a className="btn btn--primary" href="/">
            Home
          </a>
          <a className="btn btn--ghost" href="/ops">
            Ops console
          </a>
        </div>
      </main>
    </div>
  );
}

export function App() {
  const pathname = usePathname();

  const chatMatch = /^\/chat\/([^/]+)\/?$/.exec(pathname);
  if (chatMatch !== null) {
    const rawToken = chatMatch[1] ?? "";
    let token = rawToken;
    try {
      token = decodeURIComponent(rawToken);
    } catch {
      token = rawToken;
    }
    return <ChatPage token={token} />;
  }

  if (pathname === "/chat" || pathname === "/chat/" || pathname === "/login" || pathname === "/login/") {
    return <CustomerPortal />;
  }

  if (pathname === "/ops" || pathname === "/ops/") {
    return <OpsPage />;
  }

  if (pathname === "/" || pathname === "/index.html") {
    return <LandingPage />;
  }

  return <NotFoundPage />;
}
