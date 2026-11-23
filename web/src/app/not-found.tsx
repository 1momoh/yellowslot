import Link from "next/link";

export default function NotFoundPage() {
  return (
    <div style={{ maxWidth: 680, width: "100%", marginInline: "auto" }}>
      <div className="ticket-frame">
        <article className="ticket-card ticket-card-raffle">
          <div className="ticket-card-main">
            <div className="ticket-meta-row">
              <span className="ticket-kicker mono">VOID TICKET · 404</span>
              <span className="ticket-serial mono">NO. 0000</span>
            </div>

            <div className="ticket-primary">
              <h1 className="display" style={{ fontSize: "clamp(44px, 7vw, 64px)" }}>
                Page not found
              </h1>
              <p className="muted prose" style={{ margin: "8px 0 0", fontSize: 15 }}>
                This ticket doesn&apos;t exist. Browse live drops or return home.
              </p>
            </div>

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <Link href="/drops" className="btn btn-primary">
                Browse drops
              </Link>
              <Link href="/" className="btn">
                Home
              </Link>
            </div>
          </div>

          <div className="ticket-card-stub">
            <div className="ticket-stub-top">
              <span className="stamp stamp-error">404</span>
            </div>
            <div className="mono muted" style={{ fontSize: 12 }}>
              NOT FOUND
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
