"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ACTIVE_CHAIN } from "@/lib/config";

const NAV_ITEMS = [
  { href: "/drops", label: "Drops" },
  { href: "/create", label: "Create" },
  { href: "/id?h=ysentrant1", label: "Profiles" },
];

export function SiteHeader() {
  const pathname = usePathname();

  return (
    <header className="site-header">
      <div className="container header-inner">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Link href="/" className="brand" aria-label="YellowSlot home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/brand/yellowslot-lockup.svg"
              alt="YellowSlot"
              width={194}
              height={32}
              className="brand-lockup"
            />
          </Link>
          {ACTIVE_CHAIN.isTestnet && <span className="testnet-pill">Test network</span>}
        </div>

        <nav className="site-nav" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const base = item.href.split("?")[0];
            const active = pathname === base || pathname?.startsWith(`${base}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`nav-link${active ? " active" : ""}`}
              >
                {item.label}
              </Link>
            );
          })}
          <a href="/api/drops" className="nav-link" style={{ fontSize: 13 }}>
            API
          </a>
        </nav>
      </div>
    </header>
  );
}
