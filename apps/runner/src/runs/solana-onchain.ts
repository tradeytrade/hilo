import {
  associatedTokenAddress,
  tokenProgramAddress,
  type MintInfo,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError, type StepHandle, type TransferRequest } from "@hilo/engine";
import { nativeToken, type SolanaChainKey, type TxHash } from "@hilo/graph";
import { address, createNoopSigner, type Instruction } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  getTransferCheckedWithFeeInstruction,
} from "@solana-program/token-2022";
import type { SolanaPipeline, SolanaWalletOfIntent } from "../tx/solana-pipeline";
import { originOf } from "./origin";
import { solanaAddress, solanaChain } from "./solana-values";
import {
  amountText,
  describeSpends,
  isMint,
  networkName,
  rentLine,
  requireWalletAddress,
  tokenLine,
  txHash,
  verifiedToken,
  walletLine,
} from "./solana-words";

/** Accounts one close transaction takes: each adds a 32-byte key, well within Solana's size limit. */
export const CLOSE_PER_TX = 20;

/** Each Solana step sends one transaction: opening token accounts is part of it. */
const SEQ = 0;

/** What a Token-2022 mint keeps of a transfer: rounded up, as its program does. */
export function transferFeeOf(raw: bigint, fee: MintInfo["transferFee"]): bigint {
  if (fee === undefined) {
    return 0n;
  }
  const charged = (raw * BigInt(fee.basisPoints) + 9_999n) / 10_000n;
  return charged < fee.maximum ? charged : fee.maximum;
}

/**
 * Transfers on Solana (ADR-0022). Swaps are in `SolanaSwaps`, tokens in `TokenActions`. Each builds
 * instructions and hands them to the Solana pipeline, which simulates, checks and signs.
 */
export class SolanaActions {
  constructor(
    private readonly solana: SolanaClients,
    private readonly pipeline: SolanaPipeline,
    private readonly wallet: (id: string) => SolanaWalletOfIntent,
  ) {}

  /**
   * Closes a wallet's empty token accounts and sends their rent to another wallet (ADR-0025 §3), at
   * most `CLOSE_PER_TX` at a time. Outside a run, with the usual confirmation. Accounts holding any
   * token are left alone: their program would refuse anyway.
   */
  async closeEmptyAccounts(
    chainKey: SolanaChainKey,
    walletId: string,
    rentToId: string,
  ): Promise<{ readonly closed: number; readonly left: number; readonly hash: TxHash }> {
    const owner = this.wallet(walletId);
    const rentTo = this.wallet(rentToId);
    if (rentTo.id === owner.id) {
      throw new HiloError(
        "bad-value",
        "Send the rent to another wallet: this one is being removed.",
      );
    }
    const empty = (await this.solana.tokenAccounts(chainKey, owner.address)).filter(
      ({ raw }) => raw === 0n,
    );
    if (empty.length === 0) {
      throw new HiloError(
        "bad-value",
        `${owner.label} has no empty token accounts on ${networkName(chainKey)}.`,
      );
    }
    const now = empty.slice(0, CLOSE_PER_TX);
    const rent = now.reduce((sum, { lamports }) => sum + lamports, 0n);
    const signer = createNoopSigner(address(owner.address));
    const settled = await this.pipeline.send(
      {
        purpose: "close-accounts",
        chainKey,
        wallet: owner,
        to: rentTo.address,
        instructions: now.map(({ account, program }) =>
          getCloseAccountInstruction(
            { account: address(account), destination: address(rentTo.address), owner: signer },
            { programAddress: tokenProgramAddress(program) },
          ),
        ),
        spends: [],
        title: `Close ${String(now.length)} empty token account${now.length === 1 ? "" : "s"}`,
        lines: [
          ["Wallet", walletLine(owner)],
          ["Accounts", String(now.length)],
          ["Rent returned", `${amountText(nativeToken(chainKey), rent)} to ${walletLine(rentTo)}`],
          ["Network", networkName(chainKey)],
        ],
        describe: describeSpends(chainKey),
      },
      { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 },
    );
    return { closed: now.length, left: empty.length - now.length, hash: txHash(settled) };
  }

  /** Sends SOL or a token. A missing token account of the recipient is opened, at our expense. */
  async transfer(step: StepHandle, request: TransferRequest): Promise<TxHash> {
    const chainKey = solanaChain(request.chain);
    const from = this.wallet(request.from.id);
    const to = solanaAddress(request.to);
    const origin = originOf(step, SEQ, request.confirmations);
    const sent = await this.pipeline.resume(
      { purpose: "transfer", chainKey, wallet: from, to },
      origin,
    );
    if (sent !== undefined) {
      return txHash(sent);
    }
    const mint = await verifiedToken(this.solana, chainKey, request.amount.token);
    const { token } = mint;
    const { raw } = request.amount;
    await requireWalletAddress(this.solana, chainKey, to);

    const payer = createNoopSigner(address(from.address));
    const instructions: Instruction[] = [];
    const extra: [string, string][] = [];
    let rent = 0n;
    if (isMint(token)) {
      const destination = await associatedTokenAddress(to, token);
      const programAddress = tokenProgramAddress(token.program ?? "token");
      if (!(await this.solana.accountExists(chainKey, destination))) {
        rent = await this.solana.rentExemption(chainKey, mint.accountSize);
        extra.push(["Account rent", rentLine(chainKey, rent, `the recipient's`, token)]);
        instructions.push(
          getCreateAssociatedTokenIdempotentInstruction({
            payer,
            ata: destination,
            owner: address(to),
            mint: address(token.address),
            tokenProgram: programAddress,
          }),
        );
      }
      const move = {
        source: await associatedTokenAddress(from.address, token),
        mint: address(token.address),
        destination,
        authority: payer,
        amount: raw,
        decimals: token.decimals,
      };
      const fee = transferFeeOf(raw, mint.transferFee);
      if (mint.transferFee === undefined) {
        instructions.push(getTransferCheckedInstruction(move, { programAddress }));
      } else {
        // The program refuses if the fee changed since, so what was shown is what happens.
        instructions.push(
          getTransferCheckedWithFeeInstruction({ ...move, fee }, { programAddress }),
        );
        extra.push(["Transfer fee", `${amountText(token, fee)}, kept by the token`]);
        extra.push(["They receive", amountText(token, raw - fee)]);
      }
    } else {
      instructions.push(
        getTransferSolInstruction({ source: payer, destination: address(to), amount: raw }),
      );
    }
    const settled = await this.pipeline.send(
      {
        purpose: "transfer",
        chainKey,
        wallet: from,
        to,
        instructions,
        spends: [{ token: token.address, amount: raw }],
        rent,
        title: `Send ${amountText(token, raw)}`,
        lines: [
          ["From", walletLine(from)],
          ["To", to],
          ["Amount", amountText(token, raw)],
          ["Token", tokenLine(token)],
          ...extra,
          ["Network", networkName(chainKey)],
        ],
        describe: describeSpends(chainKey, token),
      },
      origin,
    );
    return txHash(settled);
  }
}
