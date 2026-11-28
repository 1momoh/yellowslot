import Link from "next/link";
import { ACTIVE_CHAIN, explorerAddressUrl } from "@/lib/config";

const HACKATHON_URL =
  "https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf";

export function SiteFooter() {
  const contractUrl = `${explorerAddressUrl(ACTIVE_CHAIN.yellowSlotAddress)}#code`;

  return (
    <footer className="site-footer">
      <div className="container footer-wrap">
        <div className="footer-perf" aria-hidden="true" />
        <div className="footer-main">
          <p className="footer-credit">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/yellowslot-mark.svg" alt="" width={20} height={20} className="footer-mark" />
            <span>
              Built for the{" "}
              <a href={HACKATHON_URL} target="_blank" rel="noreferrer">
                Binance Wallet x BNB Chain Agent ID Hackathon
              </a>{" "}
              by{" "}
              <a href="https://alamin.info" target="_blank" rel="noreferrer">
                alamin.info
              </a>
            </span>
          </p>

          <nav className="footer-nav" aria-label="Footer">
            <a href={contractUrl} target="_blank" rel="noreferrer">
              Contract on BscScan
            </a>
            <Link href="/about">Owner permissions</Link>
            <Link href="/agent-id">Get Agent ID</Link>
            <a href="/skill.md" title="Agent guide, /llms.txt and /api/drops">
              For agents
            </a>
          </nav>
        </div>

        <p className="footer-fine">
          {ACTIVE_CHAIN.isTestnet ? "BNB Smart Chain Testnet. " : ""}
          Independent project, not affiliated with or endorsed by Binance.
        </p>
      </div>
    </footer>
  );
}
