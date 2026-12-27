import {
  KNOWN_CHAINS,
  NETWORKS,
  STABLECOINS,
  chainKeyOf,
  chainRef,
  decodeValue,
  encodeValue,
  findChain,
  isListPinType,
  isSameToken,
  formatUnits,
  nativeToken,
  networkOfChain,
  parseAmount,
  tokenKey,
  versionOf,
  type DataPin,
  type TokenRef,
  type TypedValue,
} from "@hilo/graph";
import { useMemo, type ReactElement } from "react";
import { z } from "zod";
import { useDocStore, type Json } from "../../document/doc-store";
import { TextField } from "./text-field";
import { homeChain } from "../../networks/script-network";
import { tokenLabel } from "./token-label";
import { NetworkOptions } from "./network-options";
import { useScriptWallets, useWalletLabel } from "../../runner/use-wallets";

const SELECT =
  "nodrag w-full min-w-0 rounded-sm border border-line bg-field px-1 py-0.5 text-ink focus-visible:outline-2 focus-visible:outline-brand";

function encode(typed: TypedValue): Json {
  return z.json().parse(encodeValue(typed).value);
}

interface TokenGroup {
  readonly label: string;
  readonly tokens: readonly TokenRef[];
}

/**
 * The tokens to choose from: first the script's network, with its coin, its stablecoin and every
 * token the script uses there; then the other networks' coins, for scripts that use two.
 */
function useTokens(): readonly TokenGroup[] {
  const nodes = useDocStore((state) => state.doc.nodes);
  const chainDefault = useDocStore((state) => state.doc.settings.chainDefault);
  return useMemo(() => {
    const tokens = new Map<string, TokenRef>();
    const add = (token: TokenRef): void => {
      tokens.set(tokenKey(token), token);
    };
    const script = networkOfChain(chainDefault);
    const version = findChain(chainDefault)?.network ?? "testnet";
    add(nativeToken(chainDefault));
    const stable = STABLECOINS[chainDefault];
    if (stable !== undefined) {
      add(stable);
    }
    for (const { key } of NETWORKS) {
      add(nativeToken(versionOf(key, version) ?? homeChain(key)));
    }
    for (const literal of nodes.flatMap((node) => Object.values(node.literals))) {
      const token = decodeValue("token", literal);
      const amount = decodeValue("amount", literal);
      if (token.ok && token.typed.type === "token") {
        add(token.typed.value);
      } else if (amount.ok && amount.typed.type === "amount") {
        add(amount.typed.value.token);
      }
    }
    const here = (token: TokenRef): boolean =>
      networkOfChain(chainKeyOf(token))?.key === script?.key;
    const all = [...tokens.values()];
    return [
      { label: script?.name ?? "This network", tokens: all.filter(here) },
      { label: "Other networks", tokens: all.filter((token) => !here(token)) },
    ];
  }, [nodes, chainDefault]);
}

function TokenSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: TokenRef | undefined;
  onChange: (token: TokenRef | undefined) => void;
}): ReactElement {
  const groups = useTokens();
  const tokens = groups.flatMap((group) => group.tokens);
  const index = value === undefined ? -1 : tokens.findIndex((token) => isSameToken(token, value));
  return (
    <select
      aria-label={label}
      className={SELECT}
      value={String(index)}
      onChange={(event) => {
        onChange(tokens[Number(event.target.value)]);
      }}
    >
      <option value="-1">—</option>
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.tokens.map((token) => (
            <option key={tokenKey(token)} value={tokens.indexOf(token)}>
              {tokenLabel(token)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export interface LiteralEditorProps {
  readonly label: string;
  readonly pin: DataPin;
  readonly value: Json | undefined;
  readonly onChange: (value: Json | undefined) => void;
}

/** Edits the value of an unwired input: the right control for each pin type. */
export function LiteralEditor({ label, pin, value, onChange }: LiteralEditorProps): ReactElement {
  const wallets = useScriptWallets();
  const labelOf = useWalletLabel();
  const shown = value ?? (pin.defaultValue as Json | undefined);
  const current = shown === undefined ? undefined : decodeValue(pin.type, shown);
  const typed = current?.ok === true ? current.typed : undefined;
  const chainDefault = useDocStore((state) => state.doc.settings.chainDefault);

  if (isListPinType(pin.type)) {
    return <span className="text-muted">Connect a list</span>;
  }
  switch (pin.type) {
    case "boolean":
      return (
        <input
          type="checkbox"
          aria-label={label}
          className="nodrag accent-brand"
          checked={shown === true}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
      );
    case "number":
      return (
        <TextField
          label={label}
          value={typeof shown === "number" ? String(shown) : ""}
          numeric
          onCommit={(text) => {
            if (text.trim() === "") {
              onChange(undefined);
              return undefined;
            }
            const number = Number(text.replace(",", "."));
            if (!Number.isFinite(number)) {
              return "Enter a number.";
            }
            onChange(number);
            return undefined;
          }}
        />
      );
    case "amount": {
      const token = typed?.type === "amount" ? typed.value.token : nativeToken(chainDefault);
      const text =
        typed?.type === "amount" ? formatUnits(typed.value.raw, typed.value.decimals) : "";
      const set = (amount: string, of: TokenRef): string | undefined => {
        if (amount.trim() === "") {
          onChange(undefined);
          return undefined;
        }
        try {
          onChange(encode({ type: "amount", value: parseAmount(amount.replace(",", "."), of) }));
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      };
      return (
        <div className="flex min-w-0 gap-1">
          <TextField label={label} value={text} numeric onCommit={(amount) => set(amount, token)} />
          <TokenSelect
            label={`${label} token`}
            value={token}
            onChange={(next) => {
              if (next !== undefined) {
                set(text === "" ? "0" : text, next);
              }
            }}
          />
        </div>
      );
    }
    case "token":
      return (
        <TokenSelect
          label={label}
          value={typed?.type === "token" ? typed.value : undefined}
          onChange={(token) => {
            onChange(token === undefined ? undefined : encode({ type: "token", value: token }));
          }}
        />
      );
    case "chain":
      return (
        <select
          aria-label={label}
          className={SELECT}
          value={typed?.type === "chain" ? typed.value.key : ""}
          onChange={(event) => {
            const key = event.target.value;
            onChange(key === "" ? undefined : encode({ type: "chain", value: chainRef(key) }));
          }}
        >
          <option value="">{pin.optional ? "Script default" : "—"}</option>
          <NetworkOptions chains={KNOWN_CHAINS} />
        </select>
      );
    case "wallet":
      return (
        <select
          aria-label={label}
          className={SELECT}
          value={typed?.type === "wallet" ? typed.value.id : ""}
          onChange={(event) => {
            const wallet = wallets.find(({ id }) => id === event.target.value);
            const decoded = wallet && decodeValue("wallet", wallet);
            onChange(decoded?.ok === true ? encode(decoded.typed) : undefined);
          }}
        >
          <option value="">—</option>
          {wallets.map((wallet) => (
            <option key={wallet.id} value={wallet.id}>
              {labelOf(wallet)}
            </option>
          ))}
        </select>
      );
    case "string":
    case "address":
    case "txHash":
      return (
        <TextField
          label={label}
          value={typeof shown === "string" ? shown : ""}
          onCommit={(text) => {
            if (text === "") {
              onChange(undefined);
              return undefined;
            }
            const decoded = decodeValue(pin.type, text);
            if (!decoded.ok) {
              return decoded.message;
            }
            onChange(text);
            return undefined;
          }}
        />
      );
  }
}
