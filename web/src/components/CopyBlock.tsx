"use client";

import { useRef, useState } from "react";

/** Invisible characters that must never ride along in a pasted command or calldata. */
const INVISIBLE_CHARS = /[\u00AD\u180E\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/g;

/** Returns the exact text to copy: invisible/zero-width characters stripped, nothing else changed. */
export function cleanCopyText(text: string): string {
  return text.replace(INVISIBLE_CHARS, "");
}

function legacyCopy(text: string): boolean {
  const prevActive = document.activeElement as HTMLElement | null;
  const el = document.createElement("textarea");
  el.value = text;
  // 16px avoids iOS zoom; contentEditable + setSelectionRange is needed for iOS Safari.
  el.contentEditable = "true";
  el.style.position = "fixed";
  el.style.top = "0";
  el.style.left = "0";
  el.style.width = "1px";
  el.style.height = "1px";
  el.style.fontSize = "16px";
  el.style.opacity = "0";
  el.style.pointerEvents = "none";
  document.body.appendChild(el);
  let ok = false;
  try {
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(el);
  window.getSelection?.()?.removeAllRanges();
  prevActive?.focus?.({ preventScroll: true });
  return ok;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  const clean = cleanCopyText(text);
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(clean);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  return legacyCopy(clean);
}

/**
 * Copies text that is still being prepared (e.g. after a network call) without losing the
 * user's tap: Safari/iOS drop clipboard permission after an await, but accept a ClipboardItem
 * whose content is a promise. Falls back to a normal copy once the text resolves.
 */
export async function copyPendingTextToClipboard(
  pending: Promise<string | null>
): Promise<boolean> {
  const CI = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (CI && navigator.clipboard && typeof navigator.clipboard.write === "function") {
    try {
      const blob = pending.then((t) => {
        if (t == null) throw new Error("nothing to copy");
        return new Blob([cleanCopyText(t)], { type: "text/plain" });
      });
      await navigator.clipboard.write([new CI({ "text/plain": blob })]);
      return true;
    } catch {
      // fall through
    }
  }
  const text = await pending.catch(() => null);
  if (text == null) return false;
  return copyTextToClipboard(text);
}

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
    const ok = await copyTextToClipboard(content);
    setStatus(ok ? "copied" : "failed");
    window.setTimeout(() => setStatus("idle"), ok ? 1800 : 2200);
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
        <code>{cleanCopyText(content)}</code>
      </pre>
    </div>
  );
}
