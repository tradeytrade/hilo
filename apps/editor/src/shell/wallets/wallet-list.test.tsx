import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useRunner } from "../../runner/runner-store";
import type { RunnerChain, RunnerWallet } from "../../runner/types";
import { WalletList } from "./wallet-list";

const SOLANA = "5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N";
const WALLETS: RunnerWallet[] = [
  {
    id: "a",
    vault: "development",
    family: "evm",
    index: 0,
    address: `0x${"ab".repeat(20)}`,
    label: "Main",
  },
  { id: "b", vault: "development", family: "solana", index: 0, address: SOLANA, label: "Sol" },
];
const CHAINS: RunnerChain[] = [
  {
    key: "anvil-base-fork",
    name: "Base fork",
    network: "fork",
    family: "evm",
    addressUrl: null,
    faucetUrl: null,
  },
  {
    key: "solana-devnet",
    name: "Solana Devnet",
    network: "testnet",
    family: "solana",
    addressUrl: "https://explorer.solana.com/address/{address}?cluster=devnet",
    faucetUrl: "https://faucet.solana.com",
  },
  {
    key: "polygon-amoy",
    name: "Polygon Amoy",
    network: "testnet",
    family: "evm",
    addressUrl: null,
    faucetUrl: "https://faucet.polygon.technology",
  },
  {
    key: "anvil-polygon-fork",
    name: "Polygon fork",
    network: "fork",
    family: "evm",
    addressUrl: null,
    faucetUrl: null,
  },
];

describe("wallet list", () => {
  beforeEach(() => {
    useRunner.setState({
      wallets: WALLETS,
      chains: CHAINS,
      balanceChain: "anvil-base-fork",
      balances: new Map([["b", "1.5 SOL"]]),
      tokenBalances: new Map([["b", ["20 USDC"]]]),
      balancesLoading: false,
    });
  });

  const labels = (): (string | null)[] =>
    within(screen.getByRole("list", { name: "Wallets" }))
      .getAllByRole("textbox")
      .map((input) => input.getAttribute("value"));

  it("shows the wallets of the chosen network's family, and counts the others", () => {
    render(<WalletList onWords={() => undefined} />);
    expect(labels()).toEqual(["Main"]);
    expect(screen.getByRole("button", { name: "New wallet" })).toBeInTheDocument();
    expect(screen.getByText(/1 more wallet on Solana networks/)).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Testnets" })).toBeInTheDocument();
  });

  it("shows a placeholder while a balance is read, and a dash if none came", () => {
    useRunner.setState({ balancesLoading: true });
    const { unmount } = render(<WalletList onWords={() => undefined} />);
    expect(screen.getByRole("status", { name: "Reading the balance" })).toBeInTheDocument();
    unmount();
    useRunner.setState({ balancesLoading: false });
    render(<WalletList onWords={() => undefined} />);
    expect(screen.getByLabelText("Balance of Main")).toHaveTextContent("—");
  });

  it("offers play money in the fork's coin, and the faucet to an empty testnet wallet", () => {
    useRunner.setState({ balanceChain: "anvil-polygon-fork" });
    const { unmount } = render(<WalletList onWords={() => undefined} />);
    expect(screen.getByRole("button", { name: "Add 10,000 POL (fork)" })).toBeInTheDocument();
    unmount();
    useRunner.setState({ balanceChain: "polygon-amoy", balances: new Map([["a", "0 POL"]]) });
    render(<WalletList onWords={() => undefined} />);
    expect(screen.getByRole("link", { name: "Get test POL" })).toHaveAttribute(
      "href",
      "https://faucet.polygon.technology",
    );
  });

  it("shows a Solana wallet with its tokens and its explorer link", () => {
    useRunner.setState({ balanceChain: "solana-devnet" });
    render(<WalletList onWords={() => undefined} />);
    expect(labels()).toEqual(["Sol"]);
    expect(screen.getByLabelText("Balance of Sol")).toHaveTextContent("1.5 SOL");
    expect(screen.getByText("20 USDC")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sol on the explorer" })).toHaveAttribute(
      "href",
      `https://explorer.solana.com/address/${SOLANA}?cluster=devnet`,
    );
    expect(screen.getByRole("button", { name: "New Solana wallet" })).toBeInTheDocument();
    // Funding is for forks only.
    expect(screen.queryByRole("button", { name: /Add 10/ })).toBeNull();
  });

  it("says when a Solana network is on the public RPC, and which setting to add", () => {
    const publicDevnet: RunnerChain = {
      ...CHAINS[1]!,
      endpoint: { kind: "public", envVar: "SOLANA_DEVNET_RPC_URL", jupiterKey: false },
    };
    useRunner.setState({ chains: [publicDevnet], balanceChain: "solana-devnet" });
    const { rerender } = render(<WalletList onWords={() => undefined} />);
    expect(screen.getByRole("note", { name: "RPC endpoint" })).toHaveTextContent(
      /public RPC, which is slow and limits requests.*set SOLANA_DEVNET_RPC_URL in \.env/,
    );
    // A provider of your own needs no note, unless it is limiting requests right now.
    useRunner.setState({
      chains: [
        { ...publicDevnet, endpoint: { ...publicDevnet.endpoint, kind: "provider" } as never },
      ],
    });
    rerender(<WalletList onWords={() => undefined} />);
    expect(screen.queryByRole("note", { name: "RPC endpoint" })).toBeNull();
    useRunner.setState({ rpcLimitedAt: Date.now() });
    rerender(<WalletList onWords={() => undefined} />);
    expect(screen.getByRole("note", { name: "RPC endpoint" })).toHaveTextContent(
      "The RPC is limiting requests: Hilo spaces them out and retries.",
    );
    useRunner.setState({ rpcLimitedAt: undefined });
  });
});
