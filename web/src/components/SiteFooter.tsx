import Link from "next/link";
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
            <span className="mono" style={{ color: "var(--paper)", fontWeight: 600 }}>
              YELLOWSLOT
            </span>
            {ACTIVE_CHAIN.isTestnet && <span className="testnet-pill">TESTNET</span>}
            <span style={{ fontSize: 12 }}>
              {ACTIVE_CHAIN.isTestnet ? "BNB Smart Chain Testnet" : "BNB Smart Chain"}
            </span>
          </div>
          <div className="mono wrap-anywhere" style={{ fontSize: 12 }}>
            Contract{" "}
            <a
              href={yellowSlotCodeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              {shortAddress(ACTIVE_CHAIN.yellowSlotAddress)}
            </a>
            {" · "}
            Registry{" "}
            <a
              href={registryCodeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              {shortAddress(ACTIVE_CHAIN.registryAddress)}
            </a>
          </div>
          <p className="muted" style={{ margin: "2px 0 0", fontSize: 12 }}>
            YellowSlot is an independent project and is not affiliated with or endorsed by Binance.
          </p>
        </div>

        <div className="footer-links mono" style={{ fontSize: 12 }}>
          <Link href="/about" className="inline-link">
            Owner permissions
          </Link>
          <a href="/api/drops" className="inline-link">
            /api/drops
          </a>
          <a href="/llms.txt" className="inline-link">
            /llms.txt
          </a>
          <a href="/skill.md" className="inline-link">
            /skill.md
          </a>
          <a
            href={yellowSlotCodeUrl}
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
