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
          <div style={{ fontWeight: 600, fontSize: 15 }}>On-chain terms commitment</div>
          <div className="mono muted wrap-anywhere" style={{ fontSize: 12, marginTop: 2 }}>
            {shortHash(termsHash, 14, 10)}
          </div>
        </div>

        {!result && <span className="stamp stamp-muted">Checking</span>}
        {result?.status === "verified" && <span className="stamp">Terms match</span>}
        {result?.status === "fields-differ" && (
          <span className="stamp stamp-error">Hash matches but fields differ</span>
        )}
        {result?.status === "missing" && (
          <span className="stamp stamp-muted">Terms not published</span>
        )}
        {result?.status === "error" && (
          <span className="stamp stamp-error">Fetch error</span>
        )}
        {result?.status === "mismatch" && (
          <span className="stamp stamp-error">Terms mismatch</span>
        )}
      </div>

      {result?.status === "verified" && result.doc && (
        <>
          <p className="prose wrap-anywhere" style={{ margin: 0, fontSize: 15 }}>
            {result.doc.description}
          </p>
          <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            Verified in your browser: <code className="mono">keccak256</code> and schema fields of{" "}
            <a href={result.url} target="_blank" rel="noreferrer" className="inline-link mono">
              {result.url}
            </a>{" "}
            match the on-chain drop state.
          </p>
          {result.raw && (
            <details>
              <summary style={{ fontSize: 13, color: "var(--fade)" }}>
                View canonical terms JSON
              </summary>
              <pre
                className="code-block-pre panel-inset"
                style={{ marginTop: 8 }}
                tabIndex={0}
                role="region"
                aria-label="Canonical terms JSON"
              >
                <code>{result.raw}</code>
              </pre>
            </details>
          )}
        </>
      )}

      {result?.status === "fields-differ" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p className="text-error wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            The file at <code className="mono">{result.url}</code> hashes to the on-chain{" "}
            <code className="mono">termsHash</code>, but its schema or fields do not match this
            drop ({result.diffFields?.join(", ") || "invalid document"}).
          </p>
          {result.raw && (
            <details>
              <summary style={{ fontSize: 13, color: "var(--fade)" }}>
                Inspect raw JSON
              </summary>
              <pre
                className="code-block-pre panel-inset"
                style={{ marginTop: 8 }}
                tabIndex={0}
                role="region"
                aria-label="Raw terms JSON"
              >
                <code>{result.raw}</code>
              </pre>
            </details>
          )}
        </div>
      )}

      {result?.status === "missing" && (
        <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
          No file found at <code className="mono">{result.url}</code>. The creator committed this
          hash on-chain, but the matching JSON file has not been published here yet.
        </p>
      )}

      {result?.status === "error" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <p className="text-error wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
            Could not fetch <code className="mono">{result.url}</code>
            {result.errorDetail ? ` (${result.errorDetail})` : ""}.
          </p>
          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setRetryCount((c) => c + 1)}
            >
              Retry terms check
            </button>
          </div>
        </div>
      )}

      {result?.status === "mismatch" && (
        <p className="text-error wrap-anywhere" style={{ margin: 0, fontSize: 13 }}>
          The bytes at <code className="mono">{result.url}</code> hashed to{" "}
          <code className="mono">{result.computedHash}</code>, which does not match the on-chain{" "}
          <code className="mono">termsHash</code>.
        </p>
      )}
    </div>
  );
}
