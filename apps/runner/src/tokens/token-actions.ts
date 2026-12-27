import {
  associatedTokenAddress,
  cleanName,
  mintToInstructions,
  revokeInstructions,
  type MintInfo,
  type SolanaClients,
  WRAPPED_SOL_MINT,
} from "@hilo/chain";
import {
  NO_EVM_HOLDINGS,
  HiloError,
  type CreateTokenRequest,
  type CreatedToken,
  type GraduateRequest,
  type MintToRequest,
  type RevokeAuthorityRequest,
  type StepHandle,
  type TokenAuthority,
  type TokenStatus,
  type Holding,
} from "@hilo/engine";
import type {
  SolanaAddress,
  SolanaChainKey,
  SolanaTokenRef,
  TokenRef,
  TxHash,
  AnyAddress,
  ChainRef,
} from "@hilo/graph";
import { originOf } from "../runs/origin";
import { solanaAddress, solanaChain, solanaToken } from "../runs/solana-values";
import {
  amountText,
  describeSpends,
  isMint,
  networkName,
  rentLine,
  requireWalletAddress,
  solText,
  tokenLine,
  txHash,
  verifiedToken,
  walletLine,
  type MintToken,
} from "../runs/solana-words";
import type { SolanaCreation, SolanaPipeline, SolanaWalletOfIntent } from "../tx/solana-pipeline";
import { findLaunch, type Launchpad } from "./launchpad";
import type { MetadataStore } from "./metadata-store";
import type { ProviderId, TokenProvider } from "./provider";

const SEQ = 0;
/** A provider's own transaction, before the creation. */
const PREPARE_SEQ = 1;
/** Every standard and launchpad accepts this much. */
const MAX_URI_BYTES = 200;

const AUTHORITY_NAMES: Readonly<Record<TokenAuthority, string>> = {
  mint: "mint authority",
  freeze: "freeze authority",
  metadata: "metadata authority",
};
const WITHOUT: Readonly<Record<TokenAuthority, string>> = {
  mint: "its supply is final",
  freeze: "nobody can freeze its tokens",
  metadata: "its name, symbol and file are final",
};
/** What will hold, for good, once an authority is gone. */
const AFTER: Readonly<Record<TokenAuthority, string>> = {
  mint: "Nobody can ever make more tokens",
  freeze: "Nobody can ever freeze anyone's tokens",
  metadata: "Nobody can ever change the name, symbol or file",
};

export type TokenProviders = { readonly [Id in ProviderId]: TokenProvider<Id> };
/** The provider of an ID takes that ID's options, which the type of a lookup cannot say. */
type AnyProvider = Readonly<Record<ProviderId, TokenProvider>>;

/** Graduating pays for the pool's accounts. Far more than that means something else is charged. */
const MAX_GRADUATE_COST = 500_000_000n;

/**
 * Creating and managing tokens on Solana (ADR-0023). A provider plans a creation; like every other
 * write, it leaves through the Solana pipeline.
 */
export class TokenActions {
  constructor(
    private readonly solana: SolanaClients,
    private readonly pipeline: SolanaPipeline,
    private readonly wallet: (id: string) => SolanaWalletOfIntent,
    private readonly metadata: MetadataStore,
    private readonly providers: TokenProviders,
    private readonly launchpads: readonly Launchpad[],
  ) {}

  async create(step: StepHandle, request: CreateTokenRequest): Promise<CreatedToken> {
    const chainKey = solanaChain(request.chain);
    const wallet = this.wallet(request.wallet.id);
    const { options } = request;
    const { [options.provider]: provider } = this.providers as AnyProvider;
    const name = named("name", request.name, provider.limits.name);
    const symbol = named("symbol", request.symbol, provider.limits.symbol);
    const target = {
      purpose: "create-token",
      chainKey,
      wallet,
      to: provider.programFor(options),
    } as const;
    const origin = originOf(step, SEQ, request.confirmations);
    if (provider.prepare !== undefined && !(await this.pipeline.resume(target, origin))) {
      const own = originOf(step, PREPARE_SEQ, request.confirmations);
      await provider.prepare({ chainKey, wallet, options, origin: own });
    }
    const settled = await this.pipeline.sendCreating(target, origin, (mint) => {
      const uri = this.#metadataUri(chainKey, { ...request, name, symbol });
      return provider.createToken({ chainKey, wallet, mint, name, symbol, uri, options });
    });
    const minted = settled.changes.tokens.get(settled.account);
    const token: SolanaTokenRef =
      step.bundle?.phase === "collect"
        ? // Not on the chain yet, and nothing may use it before the bundle lands.
          {
            family: "solana",
            chain: chainKey,
            address: settled.account,
            symbol,
            decimals: minted?.decimals ?? 0,
            program: options.provider === "native" ? options.standard : "token-2022",
          }
        : await this.#created(chainKey, settled.account);
    const raw = minted?.raw ?? 0n;
    return { tx: txHash(settled), token, received: { raw, decimals: token.decimals, token } };
  }

  async mintTo(step: StepHandle, request: MintToRequest): Promise<TxHash> {
    const chainKey = solanaChain(request.chain);
    const wallet = this.wallet(request.wallet.id);
    const to = solanaAddress(request.to);
    const origin = originOf(step, SEQ, request.confirmations);
    const target = { purpose: "mint-to", chainKey, wallet, to } as const;
    const sent = await this.pipeline.resume(target, origin);
    if (sent !== undefined) {
      return txHash(sent);
    }
    const info = await verifiedToken(this.solana, chainKey, request.amount.token);
    const token = requireMint(info);
    requireAuthority(info, "mint", wallet);
    await requireWalletAddress(this.solana, chainKey, to);
    const { raw } = request.amount;
    const opened = await this.solana.accountExists(
      chainKey,
      await associatedTokenAddress(to, token),
    );
    const rent = opened ? 0n : await this.solana.rentExemption(chainKey, info.accountSize);
    const settled = await this.pipeline.send(
      {
        ...target,
        instructions: await mintToInstructions({
          program: token.program ?? "token",
          mint: token.address,
          authority: wallet.address,
          to,
          amount: raw,
          decimals: token.decimals,
        }),
        spends: [],
        rent,
        title: `Mint ${amountText(token, raw)}`,
        lines: [
          ["Mint authority", walletLine(wallet)],
          ["To", to],
          ["New tokens", amountText(token, raw)],
          ["Token", tokenLine(token)],
          ["Supply after", amountText(token, info.supply + raw)],
          ...(rent === 0n
            ? []
            : [["Account rent", rentLine(chainKey, rent, "the recipient's", token)] as const]),
          ["Network", networkName(chainKey)],
        ],
        describe: describeSpends(chainKey, token),
      },
      origin,
    );
    return txHash(settled);
  }

  /** Gives authorities up for good, all in one transaction. Ones already given up are skipped. */
  async revokeAuthority(step: StepHandle, request: RevokeAuthorityRequest): Promise<TxHash> {
    const chainKey = solanaChain(request.chain);
    const wallet = this.wallet(request.wallet.id);
    const origin = originOf(step, SEQ, request.confirmations);
    const target = {
      purpose: "set-authority",
      chainKey,
      wallet,
      to: request.token.address,
    } as const;
    const sent = await this.pipeline.resume(target, origin);
    if (sent !== undefined) {
      return txHash(sent);
    }
    const info = await verifiedToken(this.solana, chainKey, request.token);
    const token = requireMint(info);
    const gone = request.authorities.filter((kind) => info.authorities[kind] === undefined);
    const left = request.authorities.filter((kind) => info.authorities[kind] !== undefined);
    if (left.length === 0) {
      throw new HiloError("bad-value", goneText(token, gone));
    }
    if (gone.length > 0) {
      step.emit({ type: "log", level: "info", message: goneText(token, gone) });
    }
    for (const kind of left) {
      requireAuthority(info, kind, wallet);
    }
    const settled = await this.pipeline.send(
      {
        ...target,
        instructions: await revokeInstructions({
          program: token.program ?? "token",
          mint: token.address,
          owner: wallet.address,
          kinds: left,
          metadataIn: info.metadataIn,
        }),
        spends: [],
        title: `Revoke the ${left.map((kind) => AUTHORITY_NAMES[kind]).join(" and the ")} of ${token.symbol}`,
        lines: [
          ["Wallet", walletLine(wallet)],
          ["Token", tokenLine(token)],
          ...left.map((kind) => [capitalize(AUTHORITY_NAMES[kind]), AFTER[kind]] as const),
          ["Can it be undone?", "No"],
          ["Network", networkName(chainKey)],
        ],
        describe: describeSpends(chainKey, token),
      },
      origin,
    );
    return txHash(settled);
  }

  /** Where a token stands with its launchpad. */
  async status(scriptToken: TokenRef): Promise<TokenStatus> {
    const token = solanaToken(scriptToken);
    const launch = isMint(token)
      ? await findLaunch(this.launchpads, token.chain, token.address)
      : undefined;
    return launch === undefined
      ? { launchpad: "", phase: "none", progressPct: 0 }
      : {
          launchpad: launch.launchpad.title,
          phase: launch.status.phase,
          progressPct: launch.status.progressPct,
        };
  }

  /** Moves a token whose curve sold out to its exchange: anyone may, and pays for it. */
  /** Wrapped SOL is SOL, so it is left out like SOL itself. */
  async holdings(owner: AnyAddress, chain: ChainRef): Promise<readonly Holding[]> {
    if (chain.family !== "solana") {
      throw new HiloError("bad-value", NO_EVM_HOLDINGS);
    }
    const all = await this.solana.holdings(chain.key, solanaAddress(owner));
    return all.filter(({ amount }) => amount.token.address !== WRAPPED_SOL_MINT);
  }

  async graduate(step: StepHandle, request: GraduateRequest): Promise<TxHash> {
    const chainKey = solanaChain(request.chain);
    const wallet = this.wallet(request.wallet.id);
    const origin = originOf(step, SEQ, request.confirmations);
    const target = {
      purpose: "graduate",
      chainKey,
      wallet,
      to: request.token.address,
    } as const;
    const sent = await this.pipeline.resume(target, origin);
    if (sent !== undefined) {
      return txHash(sent);
    }
    const token = requireMint(await verifiedToken(this.solana, chainKey, request.token));
    const launch = await findLaunch(this.launchpads, chainKey, token.address);
    if (launch === undefined) {
      throw new HiloError("bad-value", `${token.symbol} is not from a launchpad Hilo knows.`);
    }
    const { launchpad, status } = launch;
    if (status.phase !== "graduating") {
      throw new HiloError(
        "bad-value",
        status.phase === "graduated"
          ? `${token.symbol} already graduated to ${launchpad.exchange}.`
          : `${token.symbol} cannot graduate yet: its curve on ${launchpad.title} is at ${status.progressPct.toFixed(0)} %.`,
      );
    }
    const plan = async (account?: SolanaAddress): Promise<SolanaCreation> => {
      const owner = wallet.address;
      const { instructions } = await launchpad.graduate({ chainKey, owner, token, account });
      const { sol } = await this.pipeline.preview({ chainKey, wallet, instructions });
      const cost = sol < 0n ? -sol : 0n;
      if (cost > MAX_GRADUATE_COST) {
        throw new HiloError(
          "rejected",
          `Graduating ${token.symbol} would take ${solText(chainKey, cost)}, far more than a pool's accounts cost. Nothing was sent.`,
        );
      }
      return {
        instructions,
        spends: [],
        rent: cost,
        title: `Graduate ${token.symbol} to ${launchpad.exchange}`,
        lines: [
          ["Wallet", walletLine(wallet)],
          ["Token", tokenLine(token)],
          ["From", `${launchpad.title}, where its curve sold out`],
          ["To", launchpad.exchange],
          ["Account rent", `${solText(chainKey, cost)}, for the new pool`],
          ["Network", networkName(chainKey)],
        ],
        describe: describeSpends(chainKey, token),
        accountLabel: "Liquidity position",
      };
    };
    if (launchpad.graduationCreates) {
      return txHash(await this.pipeline.sendCreating(target, origin, plan));
    }
    return txHash(await this.pipeline.send({ ...target, ...(await plan()) }, origin));
  }

  /**
   * Where the token's metadata file is. On the fork the runner stores and serves it; a real network
   * needs one that others can open too, so Hilo never uploads anything by itself.
   */
  #metadataUri(chainKey: SolanaChainKey, request: CreateTokenRequest): string {
    const uri = request.uri.trim();
    if (uri !== "") {
      if (!/^(https?|ipfs|ar):\/\/\S+$/.test(uri) || byteLength(uri) > MAX_URI_BYTES) {
        throw new HiloError(
          "bad-value",
          `The metadata URI must be a link such as https://… or ipfs://…, of at most ${String(MAX_URI_BYTES)} bytes.`,
        );
      }
      return uri;
    }
    if (chainKey === "solana-fork") {
      return this.metadata.saveMetadata(request);
    }
    if (request.description !== "" || request.image !== "") {
      throw new HiloError(
        "bad-value",
        `On ${networkName(chainKey)} the description and image must be hosted where others can open them, and Hilo uploads nothing. Paste the link of a metadata file in Metadata URI, or leave both empty.`,
      );
    }
    return "";
  }

  /** The token as the chain describes it. An RPC node may need a moment to see a new one. */
  async #created(chainKey: SolanaChainKey, mint: SolanaAddress): Promise<SolanaTokenRef> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await this.solana.tokenInfo(chainKey, mint);
      } catch (error) {
        if (tries === 5) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * tries));
      }
    }
  }
}

function requireMint({ token }: MintInfo): MintToken {
  if (!isMint(token)) {
    throw new HiloError("bad-value", "Nobody manages SOL itself. Pick a token.");
  }
  return token;
}

function requireAuthority(
  { token, authorities }: MintInfo,
  kind: TokenAuthority,
  wallet: SolanaWalletOfIntent,
): void {
  const holder = authorities[kind];
  if (holder === undefined) {
    throw new HiloError("bad-value", goneText(token, [kind]));
  }
  if (holder !== wallet.address) {
    throw new HiloError(
      "bad-value",
      `${wallet.label} does not hold the ${AUTHORITY_NAMES[kind]} of ${token.symbol}: ${holder} does. Use that wallet.`,
    );
  }
}

function goneText(token: SolanaTokenRef, kinds: readonly TokenAuthority[]): string {
  return kinds
    .map(
      (kind) =>
        `${token.symbol} has no ${AUTHORITY_NAMES[kind]} (already revoked, or never had one), so ${WITHOUT[kind]}.`,
    )
    .join(" ");
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** A name or symbol as the chain will show it, or why it cannot be used. */
function named(what: "name" | "symbol", text: string, max: number): string {
  const value = text.trim();
  if (value === "") {
    throw new HiloError("bad-value", `The token needs a ${what}.`);
  }
  if (value !== cleanName(value)) {
    throw new HiloError("bad-value", `The token's ${what} contains characters nobody can see.`);
  }
  const size = byteLength(value);
  if (size > max) {
    throw new HiloError(
      "bad-value",
      `The token's ${what} "${value}" is too long: ${String(size)} bytes of at most ${String(max)}.`,
    );
  }
  return value;
}
