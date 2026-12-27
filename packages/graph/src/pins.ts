import type { DataPinType } from "./pin-types";
import type { ValueOf } from "./values";

export interface ExecPin {
  readonly type: "exec";
  readonly label?: string | undefined;
}

export interface DataPin<
  T extends DataPinType = DataPinType,
  Accepts extends DataPinType = DataPinType,
  Optional extends boolean = boolean,
> {
  readonly type: T;
  readonly label?: string | undefined;
  /** Other types this input takes as they are, without conversion. */
  readonly accepts: readonly Accepts[];
  /** An optional input may be left unwired and without a value. */
  readonly optional: Optional;
  /** JSON value used when the input is neither wired nor given a literal. */
  readonly defaultValue?: unknown;
}

export type Pin = ExecPin | DataPin;
export type PinMap = Readonly<Record<string, Pin>>;

export function isExecPin(pin: Pin): pin is ExecPin {
  return pin.type === "exec";
}

type ValueOfUnion<T extends DataPinType> = { [K in T]: ValueOf<K> }[T];

type PinValue<P> =
  P extends DataPin<infer T, infer A, infer O>
    ? ValueOfUnion<T | A> | (O extends true ? undefined : never)
    : never;

type DataKeys<M extends PinMap> = {
  [K in keyof M]: M[K] extends ExecPin ? never : K;
}[keyof M];

/** Names of the exec pins in a pin map. */
export type ExecKeys<M extends PinMap> = {
  [K in keyof M]: M[K] extends ExecPin ? K : never;
}[keyof M] &
  string;

/** Runtime values of the data pins in a pin map, as a node sees them. */
export type PinValues<M extends PinMap> = {
  readonly [K in DataKeys<M>]: PinValue<M[K]>;
};

export interface DataPinOptions {
  readonly label?: string;
  readonly accepts?: readonly DataPinType[];
  readonly optional?: boolean;
  readonly defaultValue?: unknown;
}

// Read off the options object rather than inferred separately, so that the context a pin is used
// in (a PinMap) cannot widen its type.
type AcceptsOf<O extends DataPinOptions> = O extends { accepts: readonly (infer A)[] }
  ? Extract<A, DataPinType>
  : never;
type OptionalOf<O extends DataPinOptions> = O extends { optional: true } ? true : false;

type DataPinBuilder<T extends DataPinType> = <const O extends DataPinOptions = object>(
  options?: O,
) => DataPin<T, AcceptsOf<O>, OptionalOf<O>>;

function dataPin<T extends DataPinType>(type: T): DataPinBuilder<T> {
  return <const O extends DataPinOptions = object>(options?: O) => ({
    type,
    label: options?.label,
    // Both conditional types describe exactly these two expressions.
    accepts: (options?.accepts ?? []) as readonly AcceptsOf<O>[],
    optional: (options?.optional ?? false) as OptionalOf<O>,
    ...(options?.defaultValue === undefined ? {} : { defaultValue: options.defaultValue }),
  });
}

/** Builders for node pins, e.g. `pin.wallet({ label: "From" })`. */
export const pin = {
  exec: (options: { readonly label?: string } = {}): ExecPin => ({
    type: "exec",
    label: options.label,
  }),
  wallet: dataPin("wallet"),
  amount: dataPin("amount"),
  number: dataPin("number"),
  address: dataPin("address"),
  chain: dataPin("chain"),
  token: dataPin("token"),
  boolean: dataPin("boolean"),
  string: dataPin("string"),
  txHash: dataPin("txHash"),
  walletList: dataPin("list<wallet>"),
  tokenList: dataPin("list<token>"),
  amountList: dataPin("list<amount>"),
} as const;

/** Human label of a pin: its own label, or the pin name in words ("fromWallet" → "From wallet"). */
export function pinLabel(name: string, spec: Pin): string {
  if (spec.label !== undefined) {
    return spec.label;
  }
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
