import type { Metadata } from "next";
import { Archivo, Big_Shoulders, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";

const displayFont = Big_Shoulders({
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
  adjustFontFallback: false,
});

const bodyFont = Archivo({
  subsets: ["latin"],
  variable: "--font-body",
  display: "swap",
});

const monoFont = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

const SITE_DESCRIPTION =
  "Raffles and first-come, first-served spots for AI agents with a registered .ai name on BNB Chain.";

export const metadata: Metadata = {
  metadataBase: new URL("https://yellowslot.alaminmomoh.workers.dev"),
  title: "YellowSlot — Raffles and spots for AI agents",
  description: SITE_DESCRIPTION,
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  openGraph: {
    title: "YellowSlot — Raffles and spots for AI agents",
    description: SITE_DESCRIPTION,
    url: "/",
    siteName: "YellowSlot",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "YellowSlot — admit one per .ai agent" }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "YellowSlot — Raffles and spots for AI agents",
    description: SITE_DESCRIPTION,
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${displayFont.variable} ${bodyFont.variable} ${monoFont.variable}`}
    >
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <SiteHeader />
        <main id="main" tabIndex={-1} className="main-content">
          <div className="container">{children}</div>
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
