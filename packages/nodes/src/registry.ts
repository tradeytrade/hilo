import { createRegistry, type NodeRegistry } from "@hilo/engine";
import { approveTokenNode } from "./actions/approve-token";
import { buyTokenNode } from "./actions/buy-token";
import { bundleNode } from "./actions/bundle";
import { sellBatchNode } from "./actions/sell-batch";
import { sellTokenNode } from "./actions/sell-token";
import { tokenHoldingsNode } from "./lists/token-holdings";
import { transferNode } from "./actions/transfer";
import { rerouteNode } from "./core/reroute";
import { amountNode } from "./data/amount";
import { chainNode } from "./data/chain";
import { compareNode } from "./data/compare";
import { mathNode } from "./data/math";
import { numberNode } from "./data/number";
import { tokenNode } from "./data/token";
import { tokenPriceNode } from "./data/token-price";
import { branchNode } from "./flow/branch";
import { delayNode } from "./flow/delay";
import { forEachNode } from "./flow/for-each";
import { forEachWalletNode } from "./flow/for-each-wallet";
import { repeatNode } from "./flow/repeat";
import { sequenceNode } from "./flow/sequence";
import { stopNode } from "./flow/stop";
import { makeListNode } from "./lists/make-list";
import { tokenListNode } from "./lists/token-list";
import { walletListNode } from "./lists/wallet-list";
import { getVariableNode } from "./output/get-variable";
import { logNode } from "./output/log";
import { notifyNode } from "./output/notify";
import { setVariableNode } from "./output/set-variable";
import { checkTokenNode } from "./safety/check-token";
import { requireConfirmationNode } from "./safety/require-confirmation";
import { createTokenNode } from "./tokens/create-token";
import { graduateTokenNode } from "./tokens/graduate-token";
import { mintToNode } from "./tokens/mint-to";
import { revokeAuthorityNode } from "./tokens/revoke-authority";
import { tokenStatusNode } from "./tokens/token-status";
import { onBalanceChangeNode } from "./triggers/on-balance-change";
import { onRunNode } from "./triggers/on-run";
import { scheduleNode } from "./triggers/schedule";
import { createWalletNode } from "./wallets/create-wallet";
import { removeWalletNode } from "./wallets/remove-wallet";
import { getBalanceNode } from "./wallets/get-balance";
import { selectWalletNode } from "./wallets/select-wallet";

/** Every node type, in palette order. Types are never renamed without a graph migration. */
export const nodeRegistry: NodeRegistry = createRegistry([
  onRunNode,
  scheduleNode,
  onBalanceChangeNode,
  sequenceNode,
  branchNode,
  repeatNode,
  forEachNode,
  forEachWalletNode,
  delayNode,
  stopNode,
  rerouteNode,
  createWalletNode,
  removeWalletNode,
  selectWalletNode,
  getBalanceNode,
  transferNode,
  buyTokenNode,
  sellTokenNode,
  sellBatchNode,
  bundleNode,
  approveTokenNode,
  createTokenNode,
  mintToNode,
  revokeAuthorityNode,
  tokenStatusNode,
  graduateTokenNode,
  checkTokenNode,
  requireConfirmationNode,
  walletListNode,
  tokenListNode,
  tokenHoldingsNode,
  makeListNode,
  amountNode,
  tokenNode,
  chainNode,
  numberNode,
  mathNode,
  compareNode,
  tokenPriceNode,
  logNode,
  notifyNode,
  setVariableNode,
  getVariableNode,
]);
