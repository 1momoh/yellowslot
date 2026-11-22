"use client";

import { mapFriendlyError } from "@/lib/errors";

export function ErrorNotice({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}) {
  if (!error) return null;
  const { message, raw } = mapFriendlyError(error);
  const showRaw = raw.trim() !== "" && raw.trim() !== message.trim();

  return (
    <div className="notice notice-error" role="alert">
      <div className="error-notice-msg">{message}</div>
      {onRetry && (
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {showRaw && (
        <details className="tech-details" style={{ marginTop: 8 }}>
          <summary>Technical details</summary>
          <pre className="tech-raw mono wrap-anywhere">{raw}</pre>
        </details>
      )}
    </div>
  );
}
