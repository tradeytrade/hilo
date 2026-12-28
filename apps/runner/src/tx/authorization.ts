import { createHash } from "node:crypto";
import type { Address, Hex } from "viem";

/** The fields a user approves. The nonce is assigned after approval, unless it is fixed. */
export interface ApprovedFields {
  readonly chainId: number;
  readonly from: Address;
  readonly to: Address;
  readonly value: bigint;
  readonly data: Hex;
  readonly gas: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

/** SHA-256 of the approved fields in a fixed order: what a confirmation binds to (ADR-0019). */
export function digestOf(fields: ApprovedFields): string {
  const canonical = [
    fields.chainId,
    fields.from.toLowerCase(),
    fields.to.toLowerCase(),
    fields.value,
    fields.data.toLowerCase(),
    fields.gas,
    fields.maxFeePerGas,
    fields.maxPriorityFeePerGas,
  ]
    .map(String)
    .join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * How the user allowed it: a click, a click plus the vault password, or earlier, with a schedule's
 * grant (ADR-0019) or with a rule (ADR-0028 §C), which is named and whose key signs it.
 */
export type AuthorizationLevel = "confirm" | "step-up" | "granted" | "policy";

/** Only authorizations issued here are accepted, so a look-alike object is refused. */
const issued = new WeakSet<object>();

// Set once by the class's static block: the only code that can create or use up an
// authorization. Neither is reachable from outside this module.
let mint!: (
  digest: string,
  level: AuthorizationLevel,
  nonce: number | undefined,
  grantId: string | undefined,
) => Authorization;
let useUp!: (authorization: Authorization, fields: ApprovedFields, nonce: number) => void;
let useUpDigest!: (authorization: Authorization, digest: string) => void;

/**
 * Permission to sign one transaction: the user approved exactly these fields. It works once.
 * Only `issueAuthorization` creates it. ESLint allows only the confirmation broker to import that
 * (and a source test checks it), so it is issued only after the pipeline's earlier stages and the
 * user's approval.
 */
export class Authorization {
  #used = false;

  private constructor(
    readonly digest: string,
    readonly level: AuthorizationLevel,
    /** Set for replacements (Speed up / Cancel), which must reuse their original's nonce. */
    readonly nonce: number | undefined,
    /** For `granted` and `policy`: the grant or rule whose key signs. */
    readonly grantId: string | undefined,
  ) {}

  static {
    mint = (digest, level, nonce, grantId) => {
      if ((level === "granted" || level === "policy") !== (grantId !== undefined)) {
        throw new Error("A granted authorization names its grant or rule, and only it does.");
      }
      const authorization = new Authorization(digest, level, nonce, grantId);
      issued.add(authorization);
      return authorization;
    };
    useUp = (authorization, fields, nonce) => {
      authorization.#consume(fields, nonce);
    };
    useUpDigest = (authorization, digest) => {
      authorization.#consumeDigest(digest);
    };
  }

  /** Solana (ADR-0022 §4): the digest of the message with its blockhash blanked. No nonce. */
  #consumeDigest(digest: string): void {
    if (this.#used) {
      throw new Error("Refusing to sign: this approval was already used.");
    }
    if (this.nonce !== undefined) {
      throw new Error("Refusing to sign: this approval is for an EVM replacement.");
    }
    if (digest !== this.digest) {
      throw new Error("Refusing to sign: the transaction differs from what was approved.");
    }
    this.#used = true;
  }

  #consume(fields: ApprovedFields, nonce: number): void {
    if (this.#used) {
      throw new Error("Refusing to sign: this approval was already used.");
    }
    if (digestOf(fields) !== this.digest) {
      throw new Error("Refusing to sign: the transaction differs from what was approved.");
    }
    if (this.nonce !== undefined && this.nonce !== nonce) {
      throw new Error("Refusing to sign: the nonce differs from what was approved.");
    }
    this.#used = true;
  }
}

/**
 * Checks that `authorization` covers the transaction about to be signed, and uses it up. Throws for
 * anything else: an object Hilo did not issue, other fields, another nonce, or a second use. Never
 * calls code on the object it is given, so a look-alike cannot answer for itself.
 */
export function consumeAuthorization(
  authorization: unknown,
  fields: ApprovedFields,
  nonce: number,
): void {
  if (typeof authorization !== "object" || authorization === null || !issued.has(authorization)) {
    throw new Error("Refusing to sign: the authorization was not issued by Hilo.");
  }
  useUp(authorization as Authorization, fields, nonce);
}

/**
 * The Solana counterpart of `consumeAuthorization`: checks that `authorization` was issued for
 * this digest (see `solanaApprovalDigest`), and uses it up.
 */
export function consumeSolanaAuthorization(authorization: unknown, digest: string): void {
  if (typeof authorization !== "object" || authorization === null || !issued.has(authorization)) {
    throw new Error("Refusing to sign: the authorization was not issued by Hilo.");
  }
  useUpDigest(authorization as Authorization, digest);
}

/** Only the confirmation broker may call this (ESLint `no-restricted-imports`). */
export function issueAuthorization(
  digest: string,
  level: AuthorizationLevel,
  nonce?: number,
  grantId?: string,
): Authorization {
  return mint(digest, level, nonce, grantId);
}
