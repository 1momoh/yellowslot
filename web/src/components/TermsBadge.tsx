"use client";

import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { fetchAndVerifyTerms, type TermsVerificationResult } from "@/lib/terms";
import { shortHash } from "@/lib/format";

export function TermsBadge({
  termsHash,
  onVerified,
}: {
  termsHash: Hex;
  onVerified?: (result: TermsVerificationResult) => void;
}) {
  const [result, setResult] = useState<TermsVerificationResult | null>(null);

  useEffect(() => {
    let active = true;
    fetchAndVerifyTerms(termsHash).then((res) => {
      if (!active) return;
      setResult(res);
      onVerified?.(res);
    });
    return () => {
      active = false;
    };
  }, [termsHash, onVerified]);

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>On-chain terms commitment</div>
          <div className="mono muted" style={{ fontSize: 12, marginTop: 2 }}>
            {shortHash(termsHash, 14, 10)}
          </div>
        </div>

        {!result && <span className="stamp stamp-muted">Checking</span>}
        {result?.status === "verified" && <span className="stamp">Terms match</span>}
        {result?.status === "missing" && (
          <span className="stamp stamp-muted">Terms not published</span>
        )}
        {result?.status === "mismatch" && (
          <span className="stamp stamp-error">Terms mismatch</span>
        )}
      </div>

      {result?.status === "verified" && result.doc && (
        <>
          <p className="prose" style={{ margin: 0, fontSize: 15 }}>
            {result.doc.description}
          </p>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Verified in your browser: <code className="mono">keccak256</code> of{" "}
            <a href={result.url} target="_blank" rel="noreferrer" className="inline-link mono">
              {result.url}
            </a>{" "}
            matches the immutable hash stored in the contract.
          </p>
          {result.raw && (
            <details>
              <summary style={{ fontSize: 13, color: "var(--fade)" }}>
                View canonical terms JSON
              </summary>
              <pre className="code-block-pre panel-inset" style={{ marginTop: 8 }}>
                <code>{result.raw}</code>
              </pre>
            </details>
          )}
        </>
      )}

      {result?.status === "missing" && (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          No file found at <code className="mono">{result.url}</code>. The creator committed this
          hash on-chain, but the matching JSON file has not been published here yet.
        </p>
      )}

      {result?.status === "mismatch" && (
        <p className="text-error" style={{ margin: 0, fontSize: 13 }}>
          The bytes at <code className="mono">{result.url}</code> hashed to{" "}
          <code className="mono">{result.computedHash}</code>, which does not match the on-chain{" "}
          <code className="mono">termsHash</code>.
        </p>
      )}
    </div>
  );
}
