import { createHash, randomUUID } from "node:crypto";
import { RequestError } from "../http/errors";
import type { Vaults } from "../keystore/vaults";
import { issueAuthorization, type Authorization, type AuthorizationLevel } from "./authorization";

/** What an editor shows in the confirmation dialog. */
export interface ConfirmationView {
  readonly id: string;
  readonly runId: string | undefined;
  readonly title: string;
  readonly lines: readonly (readonly [string, string])[];
  /** Present for transactions: the editor sends it back, so approving binds to these fields. */
  readonly digest: string | undefined;
  /** The vault password is needed, and why (ADR-0019). */
  readonly stepUp: string | undefined;
  /** The network it is for, by key. Undefined for a plain question. */
  readonly chain: string | undefined;
  readonly createdAt: number;
}

export type ConfirmationMessage =
  | { readonly type: "confirm"; readonly request: ConfirmationView }
  | { readonly type: "confirm-closed"; readonly id: string; readonly outcome: string };

export interface Decision {
  readonly approve: boolean;
  readonly digest?: string | undefined;
  readonly password?: string | undefined;
}

interface Pending {
  readonly view: ConfirmationView;
  readonly level: AuthorizationLevel;
  readonly settle: (approved: boolean) => void;
}

/**
 * Asks the user, in every connected editor, and waits. Approving a transaction returns an
 * `Authorization` for exactly the fields shown; a step-up approval also needs the vault password.
 */
export class ConfirmationBroker {
  readonly #pending = new Map<string, Pending>();

  constructor(
    private readonly vaults: Vaults,
    private readonly publish: (message: ConfirmationMessage) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** For a transaction. Resolves to an authorization, or undefined if declined. */
  async authorize(request: {
    readonly runId: string | undefined;
    /** Its vault's password is the one a step-up asks for. */
    readonly chain: string;
    readonly title: string;
    readonly lines: readonly (readonly [string, string])[];
    readonly digest: string;
    readonly stepUp: string | undefined;
    readonly nonce?: number;
    readonly signal?: AbortSignal | undefined;
  }): Promise<Authorization | undefined> {
    const level: AuthorizationLevel = request.stepUp === undefined ? "confirm" : "step-up";
    const approved = await this.#ask(request, request.digest, level, request.signal);
    return approved ? issueAuthorization(request.digest, level, request.nonce) : undefined;
  }

  /**
   * For several transactions shown in one dialog (ADR-0023 §8). The answer binds to all of their
   * digests at once, and gives one single-use authorization for each, in order.
   */
  async authorizeAll(request: {
    readonly runId: string | undefined;
    readonly chain: string;
    readonly title: string;
    readonly lines: readonly (readonly [string, string])[];
    readonly digests: readonly string[];
    readonly stepUp: string | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<Authorization[] | undefined> {
    const level: AuthorizationLevel = request.stepUp === undefined ? "confirm" : "step-up";
    const digest = createHash("sha256").update(request.digests.join("|")).digest("hex");
    const approved = await this.#ask(request, digest, level, request.signal);
    return approved ? request.digests.map((each) => issueAuthorization(each, level)) : undefined;
  }

  /**
   * For a transaction of a scheduled run, inside its grant (ADR-0019): nobody is asked, because the
   * user allowed it earlier, with the vault password. The pipeline checks the grant first, and
   * the keystore signs only with that grant's own key.
   */
  authorizeGranted(digest: string, grantId: string): Authorization {
    return issueAuthorization(digest, "granted", undefined, grantId);
  }

  /** The same for a transaction that one of the owner's rules covers (ADR-0028 §C3). */
  authorizePolicy(digest: string, ruleId: string): Authorization {
    return issueAuthorization(digest, "policy", undefined, ruleId);
  }

  /** A plain yes/no (the Require Confirmation block). Nothing is signed with it. */
  async ask(request: {
    readonly runId: string | undefined;
    readonly title: string;
    readonly lines: readonly (readonly [string, string])[];
    readonly signal?: AbortSignal | undefined;
  }): Promise<boolean> {
    // A random value: the editor echoes it, but it can never match a transaction's digest.
    return this.#ask(
      { ...request, chain: undefined, stepUp: undefined },
      randomUUID(),
      "confirm",
      request.signal,
    );
  }

  list(): ConfirmationView[] {
    return [...this.#pending.values()].map((pending) => pending.view);
  }

  /** The user's answer. A wrong digest or password is refused and the question stays open. */
  async decide(id: string, decision: Decision): Promise<void> {
    const pending = this.#pending.get(id);
    if (pending === undefined) {
      throw new RequestError(404, "This confirmation was already answered or has ended.");
    }
    if (!decision.approve) {
      this.#close(id, "declined");
      pending.settle(false);
      return;
    }
    if (decision.digest !== pending.view.digest) {
      throw new RequestError(
        409,
        "What you approved is not what is waiting for approval. Close the dialog and look again.",
      );
    }
    if (pending.level === "step-up") {
      if (decision.password === undefined || decision.password === "") {
        throw new RequestError(401, "Enter your vault password to approve this.");
      }
      const { chain } = pending.view;
      if (chain === undefined) {
        throw new RequestError(409, "This question has no network, so no password can approve it.");
      }
      await this.vaults.forChain(chain).verifyPassword(decision.password);
      // The password check is slow: the question may have ended meanwhile.
      if (!this.#pending.has(id)) {
        throw new RequestError(404, "This confirmation was already answered or has ended.");
      }
    }
    this.#close(id, "approved");
    pending.settle(true);
  }

  #ask(
    request: {
      readonly runId: string | undefined;
      readonly chain: string | undefined;
      readonly title: string;
      readonly lines: readonly (readonly [string, string])[];
      readonly stepUp: string | undefined;
    },
    digest: string,
    level: AuthorizationLevel,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    if (signal?.aborted === true) {
      return Promise.resolve(false);
    }
    const view: ConfirmationView = {
      id: randomUUID(),
      runId: request.runId,
      title: request.title,
      lines: request.lines,
      digest,
      stepUp: request.stepUp,
      chain: request.chain,
      createdAt: this.now(),
    };
    return new Promise((resolve) => {
      const onAbort = (): void => {
        if (this.#pending.has(view.id)) {
          this.#close(view.id, "stopped");
          resolve(false);
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(view.id, {
        view,
        level,
        settle: (approved) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(approved);
        },
      });
      this.publish({ type: "confirm", request: view });
    });
  }

  #close(id: string, outcome: string): void {
    this.#pending.delete(id);
    this.publish({ type: "confirm-closed", id, outcome });
  }
}
