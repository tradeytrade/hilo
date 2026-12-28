import {
  JUPITER_PROGRAM_ADDRESS,
  LAUNCHPAD_PROGRAMS,
  associatedTokenAddress,
  isLaunchpadTrade,
  isSwapInstruction,
} from "@hilo/chain";
import { nativeToken, type SolanaAddress, type SolanaChainKey } from "@hilo/graph";
import type {
  AccountMeta,
  Instruction,
  InstructionWithAccounts,
  InstructionWithData,
  ReadonlyUint8Array,
} from "@solana/kit";
import {
  SYSTEM_PROGRAM_ADDRESS,
  SystemInstruction,
  identifySystemInstruction,
  parseTransferSolInstruction,
} from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  AssociatedTokenInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  Token2022Instruction,
  identifyAssociatedTokenInstruction,
  identifyToken2022Instruction,
  parseCreateAssociatedTokenIdempotentInstruction,
  parseTransferCheckedInstruction,
  parseTransferCheckedWithFeeInstruction,
} from "@solana-program/token-2022";
import type { SolanaWriteIntent } from "../tx/solana-pipeline";

type FullInstruction = Instruction &
  InstructionWithAccounts<readonly AccountMeta[]> &
  InstructionWithData<ReadonlyUint8Array>;

function full(instruction: Instruction): FullInstruction {
  return {
    ...instruction,
    accounts: instruction.accounts ?? [],
    data: instruction.data ?? new Uint8Array(),
  };
}

/** What decides over the parts of a transaction, once they are decoded: a grant, or a rule. */
export interface SolanaScope {
  readonly chainKey: SolanaChainKey;
  readonly swaps: boolean;
  readonly allows: (recipient: string) => boolean;
}

/**
 * Why a Solana grant does not cover what a transaction does, or undefined if it does. Its budgets
 * are checked apart (`Grants`), and the pipeline has already refused any balance change the step
 * did not declare.
 */
export async function solanaTargetRefusal(
  grant: SolanaScope,
  intent: SolanaWriteIntent,
): Promise<string | undefined> {
  switch (intent.purpose) {
    case "transfer": {
      if (!grant.allows(intent.to)) {
        return `${intent.to} is not an allowed recipient.`;
      }
      const recipient = intent.to as SolanaAddress;
      try {
        return await transferRefusal(grant, intent, recipient);
      } catch {
        return "This transfer contains an instruction the grant does not know.";
      }
    }
    case "swap":
      return swapRefusal(grant, intent);
    default:
      return `A ${intent.purpose} is not something a schedule can do.`;
  }
}

/** A transfer is one move of the declared amount, and at most the recipient's new account. */
async function transferRefusal(
  grant: SolanaScope,
  intent: SolanaWriteIntent,
  recipient: SolanaAddress,
): Promise<string | undefined> {
  const [spend, ...more] = intent.spends;
  let moves = 0;
  for (const instruction of intent.instructions.map(full)) {
    if (instruction.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS) {
      const creates =
        identifyAssociatedTokenInstruction(instruction) ===
        AssociatedTokenInstruction.CreateAssociatedTokenIdempotent;
      const { accounts } = parseCreateAssociatedTokenIdempotentInstruction(instruction);
      if (!creates || text(accounts.owner) !== recipient) {
        return "This transfer opens an account for someone other than its recipient.";
      }
      continue;
    }
    const move = await moveOf(instruction, grant, recipient);
    if (move === undefined) {
      return "This transfer contains an instruction the grant does not know.";
    }
    if (!move.arrives) {
      return "This transfer pays someone other than its recipient.";
    }
    if (more.length > 0 || spend?.token !== move.token || spend.amount !== move.amount) {
      return "The transfer's encoded amount differs from what it declares.";
    }
    moves += 1;
  }
  return moves === 1 ? undefined : "This is not a single transfer.";
}

interface Move {
  /** `native` or the mint. */
  readonly token: string;
  readonly amount: bigint;
  /** It goes to the recipient, or to the recipient's own account for that token. */
  readonly arrives: boolean;
}

async function moveOf(
  instruction: FullInstruction,
  grant: SolanaScope,
  recipient: SolanaAddress,
): Promise<Move | undefined> {
  const program = instruction.programAddress;
  if (program === SYSTEM_PROGRAM_ADDRESS) {
    if (identifySystemInstruction(instruction) !== SystemInstruction.TransferSol) {
      return undefined;
    }
    const { accounts, data } = parseTransferSolInstruction(instruction);
    return {
      token: "native",
      amount: data.amount,
      arrives: text(accounts.destination) === recipient,
    };
  }
  // The original token program shares these instructions' layout with Token-2022.
  const kind = identifyToken2022Instruction(instruction);
  const parsed =
    kind === Token2022Instruction.TransferChecked
      ? parseTransferCheckedInstruction(instruction)
      : kind === Token2022Instruction.TransferCheckedWithFee
        ? parseTransferCheckedWithFeeInstruction(instruction)
        : undefined;
  if (parsed === undefined) {
    return undefined;
  }
  const mint = text(parsed.accounts.mint) as SolanaAddress;
  const account = await associatedTokenAddress(recipient, {
    ...nativeToken(grant.chainKey),
    address: mint,
    program: program === TOKEN_2022_PROGRAM_ADDRESS ? "token-2022" : "token",
  });
  return {
    token: mint,
    amount: parsed.data.amount,
    arrives: text(parsed.accounts.destination) === account,
  };
}

function text(account: AccountMeta | undefined): string | undefined {
  return account?.address;
}

/** Every program a swap may go through: the history shows it as the transaction's target. */
function isSwapProgram(program: string): boolean {
  return program === JUPITER_PROGRAM_ADDRESS || LAUNCHPAD_PROGRAMS.has(program);
}

/**
 * Jupiter's routes are not decoded (ADR-0022 §7). Instead the pipeline holds the simulated balance
 * changes to what the swap declares: so it must declare what arrives, and may only contain
 * instructions whose effect those changes show.
 */
function swapRefusal(grant: SolanaScope, intent: SolanaWriteIntent): string | undefined {
  if (!grant.swaps || !isSwapProgram(intent.to)) {
    return "Swaps are not allowed by this grant.";
  }
  if (!intent.instructions.every((each) => isSwapInstruction(each) || isLaunchpadTrade(each))) {
    return "This swap contains an instruction the grant does not allow.";
  }
  if (intent.receives === undefined || intent.receives.amount <= 0n) {
    return "This swap does not say what must arrive in the grant's wallet.";
  }
  return undefined;
}
