import {
  STABLECOINS,
  findChain,
  formatUnits,
  nativeToken,
  networkOfChain,
  requireNetwork,
  scaledCoins,
  type ChainKey,
  type Graph,
  type VaultKind,
} from "@hilo/graph";
import { tokensBought } from "@hilo/nodes";
import { Button } from "@hilo/ui";
import { Plus, X } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import {
  RULE_ACTIONS,
  saveRule,
  type RuleInput,
  type RuleView,
} from "../../runner/auto-signing-store";
import { createRunnerRepository } from "../../runner/runner-repository";
import { useRunner } from "../../runner/runner-store";
import { passwordOf } from "../../runner/vault-names";
import { showNotice } from "../../ui-store";
import { PasswordForm } from "../wallets/password-form";
import { AnyOf, Check, FIELD, HoursSelect, LABEL } from "./choices";
import { ACTION_TEXT, chainsOf, neededFor30Days, sentence } from "./rule-text";

type Cap = RuleInput["caps"][number];

const NO_AMOUNTS = { perTx: "", perDay: "", total: "" };

/** What these scripts buy on these networks, each listed as only bought. */
function boughtBy(scripts: readonly Graph[], chains: readonly string[]): Cap[] {
  return scripts.flatMap((script) => {
    const network = networkOfChain(script.settings.chainDefault);
    return chains
      .filter((chain) => networkOfChain(chain)?.key === network?.key)
      .flatMap((chain) =>
        tokensBought(script, chain as ChainKey).map((token) => ({
          chain,
          token,
          ...NO_AMOUNTS,
          buyOnly: true,
        })),
      );
  });
}

const sameToken = (a: Cap, b: Cap): boolean =>
  a.chain === b.chain && a.token.toLowerCase() === b.token.toLowerCase();

/** Amounts to start from, in a network's coin. Each can be changed or emptied. */
function suggestedCap(chain: string): Cap {
  const network = networkOfChain(chain);
  const coins = (amount: number): string =>
    network === undefined ? "" : scaledCoins(requireNetwork(network.key), amount);
  return {
    chain,
    token: "native",
    perTx: coins(0.01),
    perDay: coins(0.05),
    total: coins(0.2),
  };
}

function newRule(vault: VaultKind): RuleInput {
  const first = chainsOf(vault)[0]?.key ?? "";
  return {
    name: "",
    vault,
    networks: [first],
    wallets: "any",
    actions: ["transfer", "swap"],
    anyToken: false,
    caps: [suggestedCap(first)],
    recipients: { any: false, ownWallets: true, addresses: [] },
    scripts: "any",
    overrideLimits: false,
    hours: 24,
  };
}

function inputOf(rule: RuleView): RuleInput {
  const { name, vault, networks, wallets, actions, anyToken, recipients, overrideLimits } = rule;
  return {
    name,
    vault,
    networks,
    wallets,
    actions,
    anyToken,
    recipients,
    overrideLimits,
    caps: rule.caps.map(({ chain, token, decimals, ...cap }) => {
      const text = (raw: string | undefined): string =>
        raw === undefined ? "" : formatUnits(BigInt(raw), decimals);
      return {
        chain,
        token,
        perTx: text(cap.perTx),
        perDay: text(cap.perDay),
        total: text(cap.total),
        ...(cap.buyOnly === true ? { buyOnly: true } : {}),
      };
    }),
    scripts:
      rule.scripts === "any"
        ? "any"
        : rule.scripts.map(({ id, hash }) => ({ id, pinned: hash !== undefined })),
    hours: Math.round((rule.expiresAt - rule.startedAt) / 3_600_000),
  };
}

const AMOUNTS = [
  ["perTx", "Per transaction"],
  ["perDay", "In 24 hours"],
  ["total", "In total"],
] as const;

function CapRow({
  cap,
  chains,
  onChange,
  onRemove,
}: {
  readonly cap: Cap;
  readonly chains: readonly { readonly key: string; readonly name: string }[];
  readonly onChange: (cap: Cap) => void;
  readonly onRemove: () => void;
}): ReactElement {
  const coin = nativeToken(cap.chain).symbol;
  const name = findChain(cap.chain)?.name ?? cap.chain;
  const stable = STABLECOINS[cap.chain as ChainKey];
  const known = stable?.address.toLowerCase() === cap.token.toLowerCase() ? stable : undefined;
  const native = cap.token === "native";
  const label = `${native ? coin : (known?.symbol ?? "Token")} on ${name}`;
  return (
    <li aria-label={label} className="space-y-1.5 rounded-md bg-panel-2 p-2">
      <div className="flex items-end gap-2">
        {chains.length > 1 && (
          <label className="w-40 shrink-0">
            <span className={LABEL}>Network</span>
            <select
              className={FIELD}
              value={cap.chain}
              onChange={(event) => {
                onChange({ ...cap, chain: event.target.value });
              }}
            >
              {chains.map((chain) => (
                <option key={chain.key} value={chain.key}>
                  {chain.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="min-w-0 flex-1">
          <span className={LABEL}>
            Token address (empty: {coin}){known === undefined ? "" : ` · ${known.symbol}`}
          </span>
          <input
            className={`${FIELD} font-mono text-xs`}
            placeholder={coin}
            value={cap.token === "native" ? "" : cap.token}
            onChange={(event) => {
              const token = event.target.value.trim();
              onChange(
                token === "" ? { ...cap, token: "native", buyOnly: false } : { ...cap, token },
              );
            }}
          />
        </label>
        <Button variant="ghost" className="px-2" aria-label={`Remove ${label}`} onClick={onRemove}>
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      {!native && (
        <Check
          checked={cap.buyOnly === true}
          onChange={(buyOnly) => {
            onChange({ ...cap, ...NO_AMOUNTS, buyOnly });
          }}
        >
          Only bought, never sent or sold
        </Check>
      )}
      {cap.buyOnly !== true && (
        <div className="grid grid-cols-3 gap-2">
          {AMOUNTS.map(([key, text]) => (
            <label key={key}>
              <span className={LABEL}>{text}</span>
              <input
                inputMode="decimal"
                placeholder="No limit"
                className={FIELD}
                value={cap[key]}
                onChange={(event) => {
                  onChange({ ...cap, [key]: event.target.value.trim() });
                }}
              />
            </label>
          ))}
        </div>
      )}
    </li>
  );
}

/** Makes a rule, or edits one: saving it takes the vault password and starts it. */
export function RuleForm({
  vault,
  editing,
  onDone,
}: {
  readonly vault: VaultKind;
  readonly editing: RuleView | undefined;
  readonly onDone: () => void;
}): ReactElement {
  const [rule, setRule] = useState<RuleInput>(() =>
    editing === undefined ? newRule(vault) : inputOf(editing),
  );
  const [addresses, setAddresses] = useState(rule.recipients.addresses.join("\n"));
  const [saved, setSaved] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  const everyWallet = useRunner((state) => state.wallets);
  const wallets = everyWallet.filter((wallet) => wallet.vault === vault);
  useEffect(() => {
    let current = true;
    createRunnerRepository()
      .list()
      .then(
        (scripts) => {
          if (current) {
            setSaved(scripts);
          }
        },
        () => undefined,
      );
    return () => {
      current = false;
    };
  }, []);

  const change = (part: Partial<RuleInput>): void => {
    setRule((before) => ({ ...before, ...part }));
  };
  const all = chainsOf(vault);
  const chosenScripts = rule.scripts === "any" ? [] : rule.scripts;
  const chains =
    rule.networks === "all" ? all : all.filter(({ key }) => rule.networks.includes(key));
  /**
   * Lists what the scripts among these that are chosen buy, and takes out what only the others
   * brought. Networks in `already` were listed before, so what you removed there stays out.
   */
  const updateBought = async (
    touched: readonly string[],
    already: readonly string[] = [],
  ): Promise<void> => {
    const ids = [...new Set([...chosenScripts.map(({ id }) => id), ...touched])];
    const repository = createRunnerRepository();
    const loaded = await Promise.all(ids.map((id) => repository.load(id)));
    const graphs = loaded.filter((graph) => graph !== undefined);
    setRule((now) => {
      const { scripts } = now;
      const isChosen = ({ id }: Graph): boolean =>
        scripts !== "any" && scripts.some((script) => script.id === id);
      const chosen = graphs.filter(isChosen);
      const on = all
        .map(({ key }) => key)
        .filter((key) => now.networks === "all" || now.networks.includes(key));
      const wanted = boughtBy(chosen, on);
      const gone = boughtBy(
        graphs.filter((graph) => !isChosen(graph)),
        on,
      ).filter((cap) => !wanted.some((other) => sameToken(cap, other)));
      const caps = now.caps.filter(
        (cap) => cap.buyOnly !== true || !gone.some((other) => sameToken(cap, other)),
      );
      const added = boughtBy(
        chosen.filter(({ id }) => touched.includes(id)),
        on.filter((key) => !already.includes(key)),
      );
      for (const cap of now.anyToken ? [] : added) {
        if (!caps.some((other) => sameToken(cap, other))) {
          caps.push(cap);
        }
      }
      return { ...now, caps };
    });
  };
  const setNetworks = (networks: RuleInput["networks"]): void => {
    void updateBought(
      chosenScripts.map(({ id }) => id),
      chains.map(({ key }) => key),
    );
    if (networks === "all") {
      change({ networks });
      return;
    }
    // Each network's coin pays its fees, so a network that is added brings a suggestion for it.
    const added = networks.filter(
      (key) => !rule.caps.some((cap) => cap.chain === key && cap.token === "native"),
    );
    change({
      networks,
      caps: [
        ...rule.caps.filter(({ chain }) => networks.includes(chain)),
        ...(rule.anyToken ? [] : added.map(suggestedCap)),
      ],
    });
  };
  const missing = neededFor30Days(rule);
  const most = missing === undefined ? 720 : 168;
  // A script is pinned unless the owner turned that off for the ones already chosen.
  const pinned = chosenScripts.every((script) => script.pinned);
  const names = new Map(
    [...(editing === undefined || editing.scripts === "any" ? [] : editing.scripts), ...saved].map(
      ({ id, name }) => [id, name],
    ),
  );

  return (
    <section
      aria-label={editing === undefined ? "New rule" : `Edit ${editing.name}`}
      className="space-y-3"
    >
      <label className="block">
        <span className={LABEL}>Name</span>
        <input
          className={FIELD}
          maxLength={60}
          value={rule.name}
          onChange={(event) => {
            change({ name: event.target.value });
          }}
        />
      </label>
      <AnyOf
        legend="Networks"
        all="all"
        allLabel={vault === "mainnet" ? "Every mainnet" : "Every test network"}
        value={rule.networks}
        options={all.map(({ key, name }) => ({ id: key, label: name }))}
        onChange={setNetworks}
      />
      <AnyOf
        legend="Wallets"
        all="any"
        allLabel="Any wallet"
        value={rule.wallets}
        options={wallets.map(({ id, label }) => ({ id, label }))}
        onChange={(chosen) => {
          change({ wallets: chosen });
        }}
      />
      <AnyOf
        legend="What it may do"
        all="any"
        allLabel="Anything a script does"
        value={rule.actions}
        options={RULE_ACTIONS.map((id) => ({ id, label: ACTION_TEXT[id] }))}
        onChange={(actions) => {
          change({ actions });
        }}
      />
      <fieldset className="space-y-1.5">
        <legend className={LABEL}>Tokens and amounts</legend>
        <Check
          checked={rule.anyToken}
          onChange={(anyToken) => {
            change({ anyToken });
            if (!anyToken) {
              void updateBought(chosenScripts.map(({ id }) => id));
            }
          }}
        >
          Any token, not only these
        </Check>
        <ul className="space-y-1.5">
          {rule.caps.map((cap, at) => (
            <CapRow
              key={at}
              cap={cap}
              chains={chains}
              onChange={(next) => {
                change({ caps: rule.caps.map((other, i) => (i === at ? next : other)) });
              }}
              onRemove={() => {
                change({ caps: rule.caps.filter((_, i) => i !== at) });
              }}
            />
          ))}
        </ul>
        <Button
          variant="ghost"
          onClick={() => {
            const chain = chains[0]?.key ?? all[0]?.key ?? "";
            change({
              caps: [...rule.caps, { chain, token: "native", ...NO_AMOUNTS }],
            });
          }}
        >
          <Plus className="size-3.5" aria-hidden="true" />
          Add a token
        </Button>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className={LABEL}>Who may receive</legend>
        <Check
          checked={rule.recipients.any}
          onChange={(any) => {
            change({ recipients: { ...rule.recipients, any } });
          }}
        >
          Anyone
        </Check>
        {!rule.recipients.any && (
          <>
            <Check
              checked={rule.recipients.ownWallets}
              onChange={(ownWallets) => {
                change({ recipients: { ...rule.recipients, ownWallets } });
              }}
            >
              My own wallets
            </Check>
            <label className="block">
              <span className={LABEL}>Other addresses (one per line)</span>
              <textarea
                rows={2}
                className="w-full rounded-md border border-line bg-field px-2 py-1 font-mono text-xs"
                value={addresses}
                onChange={(event) => {
                  setAddresses(event.target.value);
                  change({
                    recipients: {
                      ...rule.recipients,
                      addresses: event.target.value.split(/[\s,]+/).filter((text) => text !== ""),
                    },
                  });
                }}
              />
            </label>
          </>
        )}
      </fieldset>
      <AnyOf
        legend="Scripts"
        all="any"
        allLabel="Any script"
        value={rule.scripts === "any" ? "any" : rule.scripts.map(({ id }) => id)}
        options={[...names].map(([id, label]) => ({ id, label }))}
        onChange={(ids) => {
          const before = chosenScripts.map(({ id }) => id);
          const after: readonly string[] = ids === "any" ? [] : ids;
          void updateBought([
            ...before.filter((id) => !after.includes(id)),
            ...after.filter((id) => !before.includes(id)),
          ]);
          change({
            scripts:
              ids === "any"
                ? "any"
                : ids.map((id) => chosenScripts.find((s) => s.id === id) ?? { id, pinned }),
          });
        }}
      />
      {rule.scripts !== "any" && rule.scripts.length > 0 && (
        <Check
          checked={pinned}
          onChange={(pin) => {
            change({ scripts: chosenScripts.map(({ id }) => ({ id, pinned: pin })) });
          }}
        >
          Pin to this script version
        </Check>
      )}
      <Check
        checked={rule.overrideLimits}
        onChange={(overrideLimits) => {
          change({ overrideLimits });
        }}
      >
        Use these amounts instead of my spending limits
      </Check>
      <div className="grid grid-cols-2 gap-2">
        <HoursSelect
          value={rule.hours}
          most={most}
          onChange={(hours) => {
            change({ hours });
          }}
        />
        {missing !== undefined && (
          <p className="self-end pb-1.5 text-xs text-muted">For up to 30 days, choose {missing}.</p>
        )}
      </div>
      <p aria-label="What it allows" className="rounded-md bg-panel-2 p-2 text-xs">
        {sentence(
          {
            ...rule,
            scripts:
              rule.scripts === "any"
                ? "any"
                : rule.scripts.map(({ id }) => ({ name: names.get(id) ?? id })),
          },
          (id) => wallets.find((wallet) => wallet.id === id)?.label ?? "a removed wallet",
        )}
      </p>
      <PasswordForm
        label={passwordOf(vault)}
        submitLabel={editing === undefined ? "Turn it on" : "Save and turn it on"}
        onSubmit={async (password) => {
          await saveRule(editing?.id, { ...rule, hours: Math.min(rule.hours, most) }, password);
          showNotice(`"${rule.name.trim()}" is on.`);
          onDone();
        }}
      ></PasswordForm>
      <Button variant="ghost" onClick={onDone}>
        Back
      </Button>
    </section>
  );
}
