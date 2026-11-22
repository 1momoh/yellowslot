"use client";

import Link from "next/link";

export function StubSkeleton({ count = 2 }: { count?: number }) {
  return (
    <div className="rack" aria-busy="true" aria-label="Loading drops">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skeleton" style={{ padding: 24 }}>
          <div className="skeleton-line" style={{ width: "26%" }} />
          <div className="skeleton-line" style={{ width: "52%", height: 28 }} />
          <div className="skeleton-line" style={{ width: "40%" }} />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  message = "No open drops yet — create the first one",
  showCreateLink = true,
}: {
  message?: string;
  showCreateLink?: boolean;
}) {
  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <p style={{ margin: 0, fontSize: 16 }}>{message}</p>
      {showCreateLink && (
        <div>
          <Link href="/create" className="btn btn-primary">
            Create a drop
          </Link>
        </div>
      )}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="panel notice-error" role="alert" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p style={{ margin: 0, color: "var(--error)", fontWeight: 600 }}>Could not load on-chain data</p>
      <p style={{ margin: 0, fontSize: 14 }} className="muted">
        {message}
      </p>
      {onRetry && (
        <div>
          <button type="button" className="btn" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
