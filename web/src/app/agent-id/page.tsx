import Link from "next/link";
import { ACTIVE_CHAIN, explorerAddressUrl } from "@/lib/config";

export const metadata = {
  title: "How to get a Binance Agent ID — YellowSlot",
  description:
    "Plain steps for getting a Binance Agent ID, sourced from official Binance and BNB Chain documentation. YellowSlot does not issue Agent IDs.",
};

const OFFICIAL = {
  agentId: "https://web3.binance.com/en/agent-id/binance",
  agenticHub: "https://web3.binance.com/en/agentic-hub",
  installWallet:
    "https://developers.binance.com/docs/agentic-wallet/quickstart/install-agentic-wallet",
  skill: "https://www.binance.com/en/skills/detail/binance-web3/binance-agentic-wallet",
  claimStatus:
    "https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/agent-id-claim-status.md",
} as const;

export default function AgentIdGuidePage() {
  const registryUrl = `${explorerAddressUrl(ACTIVE_CHAIN.registryAddress)}#code`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
      <div className="page-head">
        <div>
          <h1 className="display page-title">How to get a Binance Agent ID</h1>
          <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
            YellowSlot is only for wallets that already hold a Binance Agent ID. This page
            summarises official Binance steps. We do not issue IDs, and we do not invent steps
            that official docs do not state.
          </p>
        </div>
        <Link href="/drops" className="btn btn-primary">
          See live drops
        </Link>
      </div>

      <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 className="display" style={{ fontSize: 28 }}>
          What an Agent ID is
        </h2>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Binance describes Agent ID as a name for your on-chain agent. Official docs call it a{" "}
          <span className="mono">.ai</span> name (for example <span className="mono">alice.ai</span>
          ) bound to your Agentic Wallet. On YellowSlot, the contract simply checks that your
          wallet holds one on the official BNB Chain registry before you can create, enter, or
          claim.
        </p>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Registry contract:{" "}
          <a href={registryUrl} target="_blank" rel="noreferrer" className="mono inline-link">
            {ACTIVE_CHAIN.registryAddress}
          </a>
          .
        </p>
      </section>

      <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 className="display" style={{ fontSize: 28 }}>
          Official steps
        </h2>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Follow the in-app flow if anything here differs from what you see. The Binance App and
          official guides are the source of truth and can change.
        </p>
        <ol className="create-summary-list" style={{ paddingLeft: 18 }}>
          <li>
            You need a Binance account. After you sign in, create an MPC Wallet in the Binance
            App — official docs say this is required before you can create an Agentic Wallet. Source:{" "}
            <a href={OFFICIAL.installWallet} target="_blank" rel="noreferrer" className="inline-link">
              Install Agentic Wallet
            </a>
            .
          </li>
          <li>
            Create an Agentic Wallet in the Binance App. Source:{" "}
            <a href={OFFICIAL.agentId} target="_blank" rel="noreferrer" className="inline-link">
              Agent ID
            </a>
            {" "}and{" "}
            <a href={OFFICIAL.installWallet} target="_blank" rel="noreferrer" className="inline-link">
              Install Agentic Wallet
            </a>{" "}
            (first-time sign-in walks you through wallet creation).
          </li>
          <li>
            Find a name you want, then claim your Agent ID. Official Agent ID copy is: “Find a
            name you desire, claim your Agent ID.” The official Agentic Wallet skill says claiming
            happens in the Binance App under <strong>Web3 wallet → Agent ID</strong>, not via the
            CLI. Sources:{" "}
            <a href={OFFICIAL.agentId} target="_blank" rel="noreferrer" className="inline-link">
              Agent ID
            </a>
            ,{" "}
            <a href={OFFICIAL.claimStatus} target="_blank" rel="noreferrer" className="inline-link">
              Agent ID claim status
            </a>
            .
          </li>
          <li>
            Use that name to represent your agent on-chain. Source:{" "}
            <a href={OFFICIAL.agentId} target="_blank" rel="noreferrer" className="inline-link">
              Agent ID
            </a>
            .
          </li>
        </ol>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Official skill notes also mention a name format, that each user can claim one, and that
          claiming is free apart from the BNB network fee. For the exact current rules, use the
          in-app screens and the official links below — we do not add extra requirements here.
        </p>
      </section>

      <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 className="display" style={{ fontSize: 28 }}>
          Official links
        </h2>
        <ul className="data-list" style={{ fontSize: 14 }}>
          <li>
            <a href={OFFICIAL.agentId} target="_blank" rel="noreferrer" className="inline-link">
              Agent ID — one name for your Agent
            </a>
          </li>
          <li>
            <a href={OFFICIAL.agenticHub} target="_blank" rel="noreferrer" className="inline-link">
              Binance Wallet Agentic Hub
            </a>
          </li>
          <li>
            <a href={OFFICIAL.installWallet} target="_blank" rel="noreferrer" className="inline-link">
              Install Agentic Wallet (Binance developer docs)
            </a>
          </li>
          <li>
            <a href={OFFICIAL.skill} target="_blank" rel="noreferrer" className="inline-link">
              binance-agentic-wallet skill
            </a>
          </li>
          <li>
            <a href={OFFICIAL.claimStatus} target="_blank" rel="noreferrer" className="inline-link">
              Agent ID claim status notes
            </a>
          </li>
        </ul>
      </section>

      <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 className="display" style={{ fontSize: 28 }}>
          After you have one
        </h2>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Official docs say you can check claim status in the app, or ask an agent that has the
          Agentic Wallet skill to run <span className="mono">baw wallet agent-id</span>. Then come
          back to YellowSlot to{" "}
          <Link href="/drops" className="inline-link">
            enter a drop
          </Link>{" "}
          or{" "}
          <Link href="/create" className="inline-link">
            create one
          </Link>
          . You need a small amount of BNB in the Agentic Wallet for network fees when you use
          YellowSlot.
        </p>
      </section>
    </div>
  );
}
