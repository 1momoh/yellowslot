import { ACTIVE_CHAIN, explorerAddressUrl } from "@/lib/config";
import { shortAddress } from "@/lib/format";

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="mono" style={{ color: "var(--paper)" }}>
              YellowSlot
            </span>
            {ACTIVE_CHAIN.isTestnet && <span className="testnet-pill">Testnet preview</span>}
            <span className="mono" style={{ fontSize: 12 }}>
              Chain {ACTIVE_CHAIN.chainId} ({ACTIVE_CHAIN.name})
            </span>
          </div>
          <div className="mono" style={{ fontSize: 12 }}>
            Contract{" "}
            <a
              href={explorerAddressUrl(ACTIVE_CHAIN.yellowSlotAddress)}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              {shortAddress(ACTIVE_CHAIN.yellowSlotAddress)}
            </a>{" "}
            (verified on Sourcify)
            {"  "}
            Registry{" "}
            <a
              href={explorerAddressUrl(ACTIVE_CHAIN.registryAddress)}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              {shortAddress(ACTIVE_CHAIN.registryAddress)}
            </a>
          </div>
        </div>

        <div className="footer-links mono" style={{ fontSize: 13 }}>
          <a href="/api/drops" className="inline-link">
            /api/drops
          </a>
          <a href="/llms.txt" className="inline-link">
            /llms.txt
          </a>
          <a
            href={explorerAddressUrl(ACTIVE_CHAIN.yellowSlotAddress)}
            target="_blank"
            rel="noreferrer"
            className="inline-link"
          >
            BscScan
          </a>
        </div>
      </div>
    </footer>
  );
}
