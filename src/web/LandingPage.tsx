import { BrandMark, Icon } from "./icons";

const PROMISES = [
  {
    icon: "chat",
    title: "Speaks first, in their language",
    body: "English, Hindi, Hinglish, and Tamil — with one clear question at a time instead of a wall of text.",
  },
  {
    icon: "shield",
    title: "Writes once, verifies twice",
    body: "Every reschedule, address change, or prepaid link is idempotent and confirmed against the courier system before we call it saved.",
  },
  {
    icon: "users",
    title: "Knows when a person is needed",
    body: "One gentle reminder, then a clean handoff. Complex cases reach the ops team with the full context attached.",
  },
] as const;

export function LandingPage() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <a href="/" className="landing-nav__brand" aria-label="Dellivery NDR Rescue home">
          <BrandMark />
        </a>
        <nav className="landing-nav__links" aria-label="Primary">
          <a href="#how-it-works">How it works</a>
          <a href="#promises">Why it works</a>
          <a className="btn btn--primary btn--sm" href="/ops">
            Open ops console <Icon name="arrow" size={15} />
          </a>
        </nav>
      </header>

      <main>
        <section className="hero">
          <div className="hero__copy">
            <p className="eyebrow">
              <span className="eyebrow__dot" /> NDR recovery for Indian deliveries
            </p>
            <h1>
              A failed delivery is a <em>second chance</em>, not a lost order.
            </h1>
            <p className="hero__lede">
              When a delivery attempt fails, most customers do not want a refund — they want their
              parcel. Dellivery NDR Rescue asks in the customer&apos;s own language, confirms before
              changing anything, and only reports a save when the courier system agrees.
            </p>
            <div className="hero__actions">
              <a className="btn btn--primary btn--lg" href="/ops">
                Open operations console <Icon name="arrow" size={17} />
              </a>
              <a className="btn btn--ghost btn--lg" href="#how-it-works">
                See how a rescue works
              </a>
            </div>
            <dl className="hero__stats">
              <div>
                <dt>4</dt>
                <dd>conversation languages</dd>
              </div>
              <div>
                <dt>300 / 300</dt>
                <dd>pilot fixtures resolved</dd>
              </div>
              <div>
                <dt>0</dt>
                <dd>promises without confirmation</dd>
              </div>
            </dl>
          </div>

          <div className="hero__visual" aria-label="Example rescue conversation">
            <div className="mock-card">
              <div className="mock-card__head">
                <span className="mock-card__avatar">
                  <Icon name="box" size={18} />
                </span>
                <div>
                  <strong>Delivery assistant</strong>
                  <span>
                    <span className="presence-dot presence-dot--live" /> Online
                  </span>
                </div>
                <span className="mock-card__chip">Example</span>
              </div>
              <div className="mock-chat">
                <div className="mock-bubble mock-bubble--agent">
                  <p>
                    Namaste! Aapka parcel kal deliver nahi ho paya. Kya main naya slot book karun?
                  </p>
                  <small>09:41</small>
                </div>
                <div className="mock-bubble mock-bubble--customer">
                  <p>Parso subah theek hai.</p>
                  <small>09:42</small>
                </div>
                <div className="mock-bubble mock-bubble--agent">
                  <p>Parso, Friday 25 Dec, morning — confirm karein?</p>
                  <small>09:42</small>
                </div>
                <div className="mock-bubble mock-bubble--customer">
                  <p>Haan sahi hai.</p>
                  <small>09:43</small>
                </div>
              </div>
              <div className="mock-result">
                <span className="mock-result__tick">
                  <Icon name="check" size={16} />
                </span>
                <div>
                  <strong>Reattempt confirmed by courier</strong>
                  <span>Fri, 25 Dec · morning · AWB DLV717C100001</span>
                </div>
              </div>
            </div>
            <div className="mock-float mock-float--top">
              <Icon name="shield" size={16} />
              <span>
                <strong>Verified first</strong> before we promise
              </span>
            </div>
            <div className="mock-float mock-float--bottom">
              <Icon name="clock" size={16} />
              <span>
                <strong>10-second</strong> average reply
              </span>
            </div>
          </div>
        </section>

        <section className="promises" id="promises">
          <div className="section-head">
            <p className="eyebrow">Why it works</p>
            <h2>Built for the messy middle of last-mile delivery.</h2>
          </div>
          <div className="promises__grid">
            {PROMISES.map((promise) => (
              <article key={promise.title} className="promise-card">
                <span className="promise-card__icon">
                  <Icon name={promise.icon} size={21} />
                </span>
                <h3>{promise.title}</h3>
                <p>{promise.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="how" id="how-it-works">
          <div className="section-head">
            <p className="eyebrow">How a rescue works</p>
            <h2>From failed attempt to confirmed delivery plan.</h2>
          </div>
          <ol className="steps">
            <li className="step-card">
              <span className="step-card__num">01</span>
              <h3>Understand the failed attempt</h3>
              <p>
                The assistant reads the NDR reason, brand rules, and language before sending one
                clear opening question. No forms, no jargon.
              </p>
            </li>
            <li className="step-card">
              <span className="step-card__num">02</span>
              <h3>Agree on the next step</h3>
              <p>
                A new slot, a corrected address, or a prepaid link — details are read back for
                confirmation whenever a change is needed.
              </p>
            </li>
            <li className="step-card">
              <span className="step-card__num">03</span>
              <h3>Write safely and verify</h3>
              <p>
                One idempotent write per confirmed plan, checked against the courier system. If the
                outcome is unclear, we reconcile instead of guessing.
              </p>
            </li>
            <li className="step-card">
              <span className="step-card__num">04</span>
              <h3>Know when to call a human</h3>
              <p>
                A reminder goes out once. If there is still no answer, the chat is flagged with full
                context for the operations team to step in.
              </p>
            </li>
          </ol>
          <div className="how__cta">
            <div>
              <h3>See the live rescue queue</h3>
              <p>Open the ops console to view conversations, load a pilot shipment, and manage brand rules.</p>
            </div>
            <a className="btn btn--primary btn--lg" href="/ops">
              Open operations console <Icon name="arrow" size={17} />
            </a>
          </div>
        </section>
      </main>

      <footer className="landing-foot">
        <BrandMark compact />
        <p>Dellivery NDR Rescue · Verified delivery recovery</p>
        <a href="/ops">Ops console</a>
      </footer>
    </div>
  );
}
