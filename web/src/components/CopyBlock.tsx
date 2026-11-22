"use client";

import { useRef, useState } from "react";

export function CopyBlock({
  label,
  content,
  hint,
}: {
  label: string;
  content: string;
  hint?: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  async function handleCopy() {
    const prevActive = document.activeElement as HTMLElement | null;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(content);
        setStatus("copied");
        window.setTimeout(() => setStatus("idle"), 1800);
        return;
      }
      throw new Error("Clipboard API unavailable");
    } catch {
      const el = document.createElement("textarea");
      el.value = content;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      el.style.pointerEvents = "none";
      document.body.appendChild(el);
      el.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      document.body.removeChild(el);
      (prevActive ?? buttonRef.current)?.focus?.();
      setStatus(ok ? "copied" : "failed");
      window.setTimeout(() => setStatus("idle"), 2200);
    }
  }

  return (
    <div className="code-block-wrap">
      <div className="code-block-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }} className="wrap-anywhere">
            {label}
          </span>
          {hint && (
            <span className="muted wrap-anywhere" style={{ fontSize: 12 }}>
              {hint}
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
          {status === "copied" && (
            <span className="stamp stamp-solid copied-stamp" role="status" aria-live="polite">
              Copied
            </span>
          )}
          {status === "failed" && (
            <span className="stamp stamp-error" role="status" aria-live="polite">
              Copy failed
            </span>
          )}
          <button ref={buttonRef} type="button" className="btn btn-sm" onClick={handleCopy}>
            Copy
          </button>
        </div>
      </div>
      <pre className="code-block-pre" tabIndex={0} role="region" aria-label={label}>
        <code>{content}</code>
      </pre>
    </div>
  );
}
