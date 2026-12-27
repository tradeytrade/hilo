import {
  decodeValue,
  encodeValue,
  isExecPin,
  pinLabel,
  type DataPin,
  type DataPinType,
  type PinMap,
  type TypedValue,
} from "@hilo/graph";
import type { DynamicValues } from "./define-node";
import { HiloError } from "./errors";
import type { StepValues } from "./events";

export type TypedValues = Readonly<Record<string, TypedValue>>;

export function dataPins(pins: PinMap): [string, DataPin][] {
  return Object.entries(pins).flatMap(([id, pin]): [string, DataPin][] =>
    isExecPin(pin) ? [] : [[id, pin]],
  );
}

export function encodeValues(values: TypedValues): StepValues {
  return Object.fromEntries(Object.entries(values).map(([id, typed]) => [id, encodeValue(typed)]));
}

/** Decodes journaled values. They were valid when written, so a failure means corruption. */
export function decodeValues(values: StepValues): TypedValues {
  return Object.fromEntries(
    Object.entries(values).map(([id, { type, value }]) => {
      const decoded = decodeValue(type, value);
      if (!decoded.ok) {
        throw new HiloError(
          "bad-value",
          `The recorded value "${id}" is damaged. ${decoded.message}`,
        );
      }
      return [id, decoded.typed];
    }),
  );
}

export function plainValues(values: TypedValues): DynamicValues {
  return Object.fromEntries(Object.entries(values).map(([id, typed]) => [id, typed.value]));
}

/** A literal or default (JSON) as a value of the pin's type, or of one it accepts. */
export function decodeForPin(pinId: string, pin: DataPin, json: unknown): TypedValue {
  const types: DataPinType[] = [pin.type, ...pin.accepts];
  for (const type of types) {
    const decoded = decodeValue(type, json);
    if (decoded.ok) {
      return decoded.typed;
    }
  }
  throw new HiloError(
    "bad-value",
    `${pinLabel(pinId, pin)}: the value is not a valid ${pin.type}.`,
  );
}

/** Checks what a node returned against its output pins. */
export function checkOutputs(title: string, pins: PinMap, outputs: DynamicValues): TypedValues {
  const result: Record<string, TypedValue> = {};
  for (const [pinId, pin] of dataPins(pins)) {
    const value = outputs[pinId];
    if (value === undefined) {
      if (pin.optional) {
        continue;
      }
      throw new HiloError("bad-output", `${title} did not produce "${pinLabel(pinId, pin)}".`);
    }
    // Encoding and decoding again proves the value matches the pin type.
    const typed = { type: pin.type, value } as TypedValue;
    const json = typeof value === "bigint" ? undefined : safeEncode(typed);
    const decoded = decodeValue(pin.type, json);
    if (!decoded.ok) {
      throw new HiloError(
        "bad-output",
        `${title} produced an invalid "${pinLabel(pinId, pin)}". ${decoded.message}`,
      );
    }
    result[pinId] = decoded.typed;
  }
  return result;
}

function safeEncode(typed: TypedValue): unknown {
  try {
    return encodeValue(typed).value;
  } catch {
    return undefined;
  }
}
