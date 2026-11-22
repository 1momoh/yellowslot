import { ACTIVE_CHAIN, explorerAddressUrl } from "@/lib/config";
import { shortAddress } from "@/lib/format";

export function SiteFooter() {
  const yellowSlotCodeUrl = `${explorerAddressUrl(ACTIVE_CHAIN.yellowSlotAddress)}#code`;
  const registryCodeUrl = `${explorerAddressUrl(ACTIVE_CHAIN.registryAddress)}#code`;

  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="mono" style={{ color: "var(--paper)" }}>
              YellowSlot
            </span>
            {ACTIVE_CHAIN.isTestnet && <span className="testnet-pill">Test network</span>}
            <span style={{ fontSize: 12 }}>
              {ACTIVE_CHAIN.isTestnet ? "BNB Test Network" : "BNB Smart Chain"}
            </span>
          </div>
          <div className="mono wrap-anywhere" style={{ fontSize: 12 }}>
            Smart contract{" "}
            <a
              href={yellowSlotCodeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              {shortAddress(ACTIVE_CHAIN.yellowSlotAddress)}
            </a>{" "}
            (View source on BscScan)
            {"  "}
            Agent registry{" "}
            <a
              href={registryCodeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              {shortAddress(ACTIVE_CHAIN.registryAddress)}
            </a>
          </div>
        </div>

        <div className="footer-links" style={{ fontSize: 13 }}>
          <a href="/api/drops" className="inline-link">
            API
          </a>
          <a href="/llms.txt" className="inline-link">
            For AI agents
          </a>
          <a
            href={yellowSlotCodeUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-link"
          >
            View on BscScan
          </a>
        </div>
      </div>
    </footer>
  );
}
