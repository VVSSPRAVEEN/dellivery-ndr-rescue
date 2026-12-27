import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { ApiError, api } from "./api";
import { channelLabel, formatTime, senderLabel } from "./format";
import { BrandMark, Icon } from "./icons";
import type { ChatView } from "./types";

interface DisplayMessage {
  readonly id: number;
  readonly sender: string;
  readonly body: string;
  readonly kind: string;
  readonly channel?: string | null;
  readonly senderName?: string | null;
  readonly createdAt: string;
}

function terminalNote(status: string, brand: string): string {
  switch (status) {
    case "rescued":
      return `Your delivery request is confirmed. ${brand} will keep you updated about the next step.`;
    case "rto":
      return `Your return request has been recorded. This chat is now closed.`;
    case "opted_out":
      return `You have opted out of delivery messages from ${brand}.`;
    case "closed":
      return `This conversation is closed. Thank you for chatting with ${brand}.`;
    default:
      return `This conversation is closed.`;
  }
}

function displaySender(message: DisplayMessage, brand: string): string {
  if (message.sender === "customer") return "You";
  if (message.sender === "ops") return message.senderName?.trim() || "Support team";
  if (message.sender === "agent") return brand;
  return senderLabel(message.sender);
}

export function ChatPage({
  token,
  onLogout,
}: {
  readonly token?: string;
  readonly onLogout?: () => void;
}) {
  const [view, setView] = useState<ChatView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<DisplayMessage | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const previousCountRef = useRef(0);

  const fetchChat = useCallback(
    (): Promise<ChatView> => (token === undefined ? api.chatMe() : api.chat(token)),
    [token],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchChat();
      setView(data);
      previousCountRef.current = data.messages.length;
    } catch (error) {
      setLoadError(
        error instanceof ApiError
          ? error.message
          : "This conversation could not be loaded. The link may be invalid or expired.",
      );
    } finally {
      setLoading(false);
    }
  }, [fetchChat]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      fetchChat()
        .then((data) => setView(data))
        .catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [fetchChat]);

  const messages: readonly DisplayMessage[] =
    view === null
      ? []
      : optimistic === null
        ? view.messages
        : [...view.messages, optimistic];

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [messages.length, view?.messages.length]);

  useEffect(() => {
    if (view === null) return;
    const count = view.messages.length;
    const last = view.messages[count - 1];
    if (count > previousCountRef.current && last !== undefined && last.sender !== "customer") {
      setAnnouncement(`New reply from ${displaySender(last, view.brand)}`);
    }
    previousCountRef.current = count;
  }, [view]);

  const resizeInput = (): void => {
    const input = inputRef.current;
    if (input === null) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
  };

  const sendMessage = async (): Promise<void> => {
    if (view === null || sending || !view.canReply) return;
    const text = draft.trim();
    if (text === "" || optimistic !== null) return;
    setDraft("");
    setSendError(null);
    setSending(true);
    setOptimistic({
      id: -1,
      sender: "customer",
      body: text,
      kind: "customer_message",
      channel: "web",
      senderName: null,
      createdAt: new Date().toISOString(),
    });
    if (inputRef.current !== null) inputRef.current.style.height = "auto";
    try {
      const updated = token === undefined ? await api.sendChatMe(text) : await api.sendChat(token, text);
      setView(updated);
      setAnnouncement("Message sent");
    } catch (error) {
      setSendError(
        error instanceof ApiError ? error.message : "Your message could not be sent. Please try again.",
      );
      setDraft(text);
    } finally {
      setOptimistic(null);
      setSending(false);
      if (window.matchMedia("(min-width: 860px)").matches) inputRef.current?.focus();
    }
  };

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void sendMessage();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  };

  if (loading && view === null) {
    return (
      <div className="chat-page">
        <aside className="chat-story" aria-hidden="true">
          <BrandMark inverse />
          <p className="chat-story__eyebrow">Delivery support</p>
          <h1 className="chat-story__title">A failed delivery is not a lost parcel.</h1>
          <p className="chat-story__lede">
            Tell us what works for you. We confirm every change with you before it is made.
          </p>
        </aside>
        <main className="chat-stage">
          <div className="chat-shell chat-shell--loading" aria-busy="true" aria-label="Loading conversation">
            <div className="skeleton skeleton--header" />
            <div className="skeleton-lines">
              <div className="skeleton skeleton--bubble" />
              <div className="skeleton skeleton--bubble skeleton--short" />
              <div className="skeleton skeleton--bubble skeleton--right" />
            </div>
            <div className="skeleton skeleton--composer" />
          </div>
        </main>
      </div>
    );
  }

  if (view === null) {
    return (
      <div className="chat-page chat-page--error">
        <main className="chat-error-card">
          <BrandMark />
          <div className="chat-error-card__icon">
            <Icon name="alert" size={26} />
          </div>
          <h1>We couldn&apos;t open this chat</h1>
          <p>{loadError ?? "The link may be invalid or no longer available."}</p>
          <button type="button" className="btn btn--primary" onClick={() => void load()}>
            <Icon name="refresh" size={16} />
            Try again
          </button>
        </main>
      </div>
    );
  }

  const lastIndex = messages.length - 1;

  return (
    <div className="chat-page">
      <aside className="chat-story">
        <BrandMark inverse />
        <div className="chat-story__body">
          <p className="chat-story__eyebrow">Delivery support</p>
          <h1 className="chat-story__title">A failed delivery is not a lost parcel.</h1>
          <p className="chat-story__lede">
            Tell us what works for you. We confirm every change with you before it is made.
          </p>
          <ol className="chat-story__steps">
            <li>
              <span className="chat-story__num">1</span>
              <span>
                <strong>Tell us what happened</strong>
                <small>Reply in English, Hindi, Hinglish, or Tamil.</small>
              </span>
            </li>
            <li>
              <span className="chat-story__num">2</span>
              <span>
                <strong>Choose a new plan</strong>
                <small>Another delivery attempt, a new address, or prepaid.</small>
              </span>
            </li>
            <li>
              <span className="chat-story__num">3</span>
              <span>
                <strong>We confirm the details</strong>
                <small>Nothing changes on your shipment until you say yes.</small>
              </span>
            </li>
          </ol>
        </div>
        <p className="chat-story__foot">
          <Icon name="shield" size={15} /> Only used to help with this delivery.
        </p>
      </aside>

      <main className="chat-stage">
        <section className="chat-shell" aria-label={`Chat with ${view.brand}`}>
          <header className="chat-header">
            <div className="chat-header__avatar" aria-hidden="true">
              <Icon name="box" size={22} />
            </div>
            <div className="chat-header__title">
              <h2>{view.brand}</h2>
              <p>
                <span className={`presence-dot${view.canReply ? " presence-dot--live" : ""}`} />
                {view.customerName !== undefined && view.customerName.trim() !== ""
                  ? `${view.customerName} · `
                  : ""}
                {view.canReply ? "Delivery assistant · replies here" : "Conversation closed"}
              </p>
            </div>
            <span className="chat-header__secure">
              <Icon name="shield" size={15} />
              Private chat
              {onLogout === undefined ? null : (
                <>
                  {" · "}
                  <button type="button" className="text-btn" onClick={onLogout}>
                    Sign out
                  </button>
                </>
              )}
            </span>
          </header>

          <div
            className="chat-messages"
            ref={scrollRef}
            role="log"
            aria-label="Conversation history"
            aria-live="off"
          >
            <div className="chat-daymark">
              <span>Delivery help</span>
            </div>
            {messages.length === 0 ? (
              <p className="chat-empty">Messages will appear here. Say hello to get started.</p>
            ) : null}
            {messages.map((message, index) => {
              if (message.sender === "system") {
                return (
                  <p key={message.id} className="chat-system">
                    {message.body}
                  </p>
                );
              }
              const mine = message.sender === "customer";
              const isOps = message.sender === "ops";
              const channel = channelLabel(message.channel);
              const showMeta = index === lastIndex || messages[index + 1]?.sender !== message.sender;
              return (
                <div
                  key={message.id}
                  className={`msg-row ${mine ? "msg-row--mine" : "msg-row--theirs"}${isOps ? " msg-row--ops" : ""}`}
                >
                  {!mine ? (
                    <div className="msg-avatar" aria-hidden="true">
                      {isOps ? "S" : <Icon name="box" size={15} />}
                    </div>
                  ) : null}
                  <div className="msg-stack">
                    <div className="msg-bubble">
                      {isOps ? (
                        <span className="msg-tag">{message.senderName?.trim() || "Support team"}</span>
                      ) : null}
                      <p>{message.body}</p>
                    </div>
                    {showMeta ? (
                      <span className="msg-meta">
                        {displaySender(message, view.brand)} · {formatTime(message.createdAt)}
                        {channel === null ? "" : ` · ${channel}`}
                        {message.id === -1 ? " · sending…" : ""}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="sr-only" aria-live="polite">
            {announcement}
          </p>

          {view.canReply ? (
            <form className="chat-composer" onSubmit={handleSubmit}>
              {sendError !== null ? (
                <div className="chat-inline-error" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{sendError}</span>
                </div>
              ) : null}
              <div className="chat-composer__row">
                <label htmlFor="chat-message" className="sr-only">
                  Type your message
                </label>
                <textarea
                  id="chat-message"
                  ref={inputRef}
                  rows={1}
                  value={draft}
                  maxLength={4000}
                  placeholder="Type your message…"
                  onChange={(event) => {
                    setDraft(event.target.value);
                    resizeInput();
                  }}
                  onKeyDown={handleKeyDown}
                  disabled={sending}
                />
                <button
                  type="submit"
                  className="send-btn"
                  disabled={sending || draft.trim() === ""}
                  aria-label="Send message"
                >
                  <Icon name="send" size={18} />
                </button>
              </div>
              <p className="chat-composer__hint">Press Enter to send · Shift + Enter for a new line</p>
            </form>
          ) : (
            <div className="chat-closed" role="status">
              <span className="chat-closed__icon">
                <Icon name={view.status === "rescued" ? "check" : "shield"} size={18} />
              </span>
              <p>{terminalNote(view.status, view.brand)}</p>
            </div>
          )}
        </section>
        <p className="chat-legal">
          <Icon name="shield" size={13} /> Your replies are used only to resolve this delivery.
        </p>
      </main>
    </div>
  );
}
