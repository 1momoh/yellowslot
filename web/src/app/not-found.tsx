import Link from "next/link";

export default function NotFoundPage() {
  return (
    <div style={{ maxWidth: 680 }}>
      <article className="ticket-stub kind-raffle">
        <div className="ticket-body">
          <div className="ticket-serial-row">
            <span className="ticket-serial">Error 404</span>
            <span className="muted" style={{ fontSize: 13 }}>
              Page not found
            </span>
          </div>

          <div>
            <h1 className="display" style={{ fontSize: 64 }}>
              We couldn’t find this page
            </h1>
            <p className="muted prose" style={{ margin: "10px 0 0", fontSize: 15 }}>
              Browse current and past drops or return to the home page.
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

        <div className="ticket-tear">
          <div className="ticket-serial-row">
            <span className="stamp stamp-error">404</span>
            <span className="punch-hole" aria-hidden="true" />
          </div>
          <div className="mono muted" style={{ fontSize: 12 }}>
            Page not found
          </div>
        </div>
      </article>
    </div>
  );
}
