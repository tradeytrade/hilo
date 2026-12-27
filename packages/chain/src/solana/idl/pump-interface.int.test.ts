import { expect, it } from "vitest";
import { z } from "zod";
import { parseIdl } from "./check-idl";
import { PUMP_INTERFACE } from "./pump-interface";

/**
 * pump.fun publishes its interface without a license, so it is not copied into this repository: this
 * test downloads it, always at the same commit.
 */
const OFFICIAL =
  "https://raw.githubusercontent.com/pump-fun/pump-public-docs/e244b35ba70864c029411e81ed1bbd4dee4d2926/idl/pump.json";

const Named = z.looseObject({ name: z.string() });
type Named = z.infer<typeof Named>;
const Published = z.object({
  address: z.string(),
  instructions: z.array(Named),
  accounts: z.array(Named),
  types: z.array(Named),
});

it("Hilo's description of pump.fun agrees with the official one", { retry: 2 }, async () => {
  const response = await fetch(OFFICIAL, { signal: AbortSignal.timeout(20_000) });
  expect(response.status).toBe(200);
  const file = Published.parse(await response.json());
  // Only what Hilo uses: the rest has shapes the reader does not know.
  const sameAs = (ours: readonly { name: string }[], theirs: readonly Named[]) =>
    ours.map(({ name }) => theirs.find((each) => each.name === name));
  expect(PUMP_INTERFACE.instructions).toHaveLength(4);
  expect(PUMP_INTERFACE).toEqual(
    parseIdl({
      address: file.address,
      instructions: sameAs(PUMP_INTERFACE.instructions, file.instructions),
      accounts: sameAs(PUMP_INTERFACE.accounts, file.accounts),
      types: sameAs(PUMP_INTERFACE.types, file.types),
    }),
  );
});
