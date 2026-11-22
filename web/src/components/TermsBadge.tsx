"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Hex } from "viem";
import {
  fetchAndVerifyTerms,
  type ExpectedTermsFields,
  type TermsVerificationResult,
} from "@/lib/terms";
import { shortHash } from "@/lib/format";

function serializeExpected(expected?: ExpectedTermsFields): string {
  if (!expected) return "";
  if (expected.kind === "raffle") {
    return `r:${expected.chainId}:${expected.endTime}:${expected.maxEntrants}:${expected.prizeAmount.toString()}:${expected.prizeToken.toLowerCase()}`;
  }
  return `s:${expected.chainId}:${expected.endTime}:${expected.maxSlots}:${expected.price.toString()}:${expected.payToken.toLowerCase()}`;
}

export function TermsBadge({
  termsHash,
  expected,
  onVerified,
}: {
  termsHash: Hex;
  expected?: ExpectedTermsFields;
  onVerified?: (result: TermsVerificationResult) => void;
}) {
  const [result, setResult] = useState<TermsVerificationResult | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const onVerifiedRef = useRef(onVerified);
  onVerifiedRef.current = onVerified;

  const expectedRef = useRef(expected);
  expectedRef.current = expected;

  const expectedKey = useMemo(() => serializeExpected(expected), [expected]);

  useEffect(() => {
    let active = true;
    setResult(null);

    fetchAndVerifyTerms(termsHash, expectedRef.current, {
      bypassCache: retryCount > 0,
    }).then((res) => {
      if (!active) return;
      setResult(res);
      onVerifiedRef.current?.(res);
    });

    return () => {
      active = false;
    };
  }, [termsHash, expectedKey, retryCount]);

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Locked rules</div>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            The creator sets these rules when creating the drop. A spot drop can still close early.
          </div>
        </div>

        {!result && <span className="stamp stamp-muted">Checking</span>}
        {result?.status === "verified" && <span className="stamp">Rules verified</span>}
        {result?.status === "fields-differ" && (
          <span className="stamp stamp-error">Rules don’t match</span>
        )}
        {result?.status === "missing" && (
          <span className="stamp stamp-muted">Rules file unavailable</span>
        )}
        {result?.status === "error" && (
          <span className="stamp stamp-error">Could not check</span>
        )}
        {result?.status === "mismatch" && (
          <span className="stamp stamp-error">Rules don’t match</span>
        )}
      </div>

      {result?.status === "verified" && result.doc && (
        <>
          <p className="prose wrap-anywhere" style={{ margin: 0, fontSize: 15 }}>
            {result.doc.description}
          </p>
          <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            The rules file matches the information saved when this drop was created.
          </p>
          <details>
            <summary style={{ fontSize: 13, color: "var(--fade)" }}>
              Technical details
            </summary>
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="mono muted wrap-anywhere" style={{ fontSize: 12 }}>
                Terms hash: <span title={termsHash}>{shortHash(termsHash, 14, 10)}</span>
              </div>
              <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 12 }}>
                Verified <code className="mono">keccak256</code> and schema fields of{" "}
                <a href={result.url} target="_blank" rel="noreferrer" className="inline-link mono">
                  {result.url}
                </a>{" "}
                against the on-chain drop state.
              </p>
              {result.raw && (
                <pre
                  className="code-block-pre panel-inset"
                  style={{ marginTop: 4 }}
                  tabIndex={0}
                  role="region"
                  aria-label="Canonical terms JSON"
                >
                  <code>{result.raw}</code>
                </pre>
              )}
            </div>
          </details>
        </>
      )}

      {result?.status === "fields-differ" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p className="text-error wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            The published rules file does not match this drop&apos;s locked settings.
          </p>
          <details>
            <summary style={{ fontSize: 13, color: "var(--fade)" }}>
              Technical details
            </summary>
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
              <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 12 }}>
                File <code className="mono">{result.url}</code> hashes to{" "}
                <code className="mono">{shortHash(termsHash, 14, 10)}</code>, but fields differ (
                {result.diffFields?.join(", ") || "invalid document"}).
              </p>
              {result.raw && (
                <pre
                  className="code-block-pre panel-inset"
                  style={{ marginTop: 4 }}
                  tabIndex={0}
                  role="region"
                  aria-label="Raw terms JSON"
                >
                  <code>{result.raw}</code>
                </pre>
              )}
            </div>
          </details>
        </div>
      )}

      {result?.status === "missing" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            YellowSlot could not find a rules file for this drop.
          </p>
          <details>
            <summary style={{ fontSize: 13, color: "var(--fade)" }}>
              Technical details
            </summary>
            <p className="muted wrap-anywhere" style={{ margin: "8px 0 0", fontSize: 12 }}>
              Expected file at <code className="mono">{result.url}</code> matching{" "}
              <code className="mono">{shortHash(termsHash, 14, 10)}</code>.
            </p>
          </details>
        </div>
      )}

      {result?.status === "error" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <p className="text-error wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            Could not load the rules file right now.
          </p>
          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setRetryCount((c) => c + 1)}
            >
              Try again
            </button>
          </div>
          {result.errorDetail && (
            <div className="mono muted wrap-anywhere" style={{ fontSize: 12 }}>
              Details: {result.errorDetail}
            </div>
          )}
        </div>
      )}

      {result?.status === "mismatch" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p className="text-error wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            The published rules file does not match what was locked when this drop was created.
          </p>
          <details>
            <summary style={{ fontSize: 13, color: "var(--fade)" }}>
              Technical details
            </summary>
            <p className="muted wrap-anywhere" style={{ margin: "8px 0 0", fontSize: 12 }}>
              <code className="mono">{result.url}</code> hashed to{" "}
              <code className="mono">{result.computedHash}</code>, expected{" "}
              <code className="mono">{termsHash}</code>.
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
