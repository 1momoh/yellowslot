import Link from "next/link";

export default function NotFoundPage() {
  return (
    <div style={{ maxWidth: 680 }}>
      <article className="ticket-stub kind-raffle">
        <div className="ticket-body">
          <div className="ticket-serial-row">
            <span className="ticket-serial">YS-VOID-0404</span>
            <span className="muted" style={{ fontSize: 13 }}>
              Page not found
            </span>
          </div>

          <div>
            <h1 className="display" style={{ fontSize: 64 }}>
              Void ticket
            </h1>
            <p className="muted prose" style={{ margin: "10px 0 0", fontSize: 15 }}>
              This ticket stub does not exist on YellowSlot. Head back to the live drops rack or
              start from the home page.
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
            <span className="stamp stamp-error">404 Void</span>
            <span className="punch-hole" aria-hidden="true" />
          </div>
          <div className="mono muted" style={{ fontSize: 12 }}>
            No matching route
          </div>
        </div>
      </article>
    </div>
  );
}
