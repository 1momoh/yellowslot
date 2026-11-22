"use client";

import { useState } from "react";

export function CopyBlock({
  label,
  content,
  hint,
}: {
  label: string;
  content: string;
  hint?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback textarea copy
      const el = document.createElement("textarea");
      el.value = content;
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div className="code-block-wrap">
      <div className="code-block-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
          {hint && (
            <span className="muted" style={{ fontSize: 12 }}>
              {hint}
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {copied && (
            <span className="stamp stamp-solid copied-stamp" role="status" aria-live="polite">
              Copied
            </span>
          )}
          <button type="button" className="btn btn-sm" onClick={handleCopy}>
            Copy
          </button>
        </div>
      </div>
      <pre className="code-block-pre">
        <code>{content}</code>
      </pre>
    </div>
  );
}
