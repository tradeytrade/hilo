import { defineNode, type SafetyReport } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

const percent = z.number().min(0).max(100);

const ADMIN_NOTE =
  "Admin controls are common for regulated stablecoins such as USDC and USDT; they do not block unless “Treat admin controls as blocking” is ticked.";

export interface SafetyVerdict {
  /** Why the token goes through No. Empty: it goes through Yes. */
  readonly blocking: readonly string[];
  /** Shown, never blocking. */
  readonly warnings: readonly string[];
}

/** Decides Yes or No from the report and the block's settings. */
export function judgeToken(
  report: SafetyReport,
  config: { readonly maxTaxPct: number; readonly treatAdminControlsAsBlocking: boolean },
): SafetyVerdict {
  const { buyTaxPct, sellTaxPct } = report;
  const limit = `your limit of ${String(config.maxTaxPct)} %`;
  const blocking = [...report.blocking];
  if (!report.sellable && blocking.length === 0) {
    blocking.push("it cannot be sold");
  }
  if (buyTaxPct > config.maxTaxPct) {
    blocking.push(`its buy tax is ${String(buyTaxPct)} %, above ${limit}`);
  }
  if (sellTaxPct > config.maxTaxPct) {
    blocking.push(`its sell tax is ${String(sellTaxPct)} %, above ${limit}`);
  }
  const warnings: string[] = [];
  const tax = Math.max(buyTaxPct, sellTaxPct);
  if (report.sellable && tax >= 1 && tax <= config.maxTaxPct) {
    warnings.push(
      `it takes a tax on trades (buy ${String(buyTaxPct)} %, sell ${String(sellTaxPct)} %), within ${limit}`,
    );
  }
  if (config.treatAdminControlsAsBlocking) {
    blocking.push(...report.adminControls);
  } else {
    warnings.push(...report.adminControls);
  }
  warnings.push(...report.warnings);
  return { blocking, warnings };
}

export const checkTokenNode = defineNode({
  type: "safety.checkToken",
  title: "Token Safety Check",
  category: "safety",
  description:
    "Simulates buying and selling a token. Goes through No if it cannot be sold, its pool holds almost nothing, or a tax is above the limit. Admin controls (owner, proxy, mint, pause, blacklist) are warnings unless you treat them as blocking.",
  example: "Put it before Buy Token and connect Yes.",
  inputs: { exec: pin.exec(), token: pin.token({ label: "Token" }) },
  outputs: {
    yes: pin.exec({ label: "Yes" }),
    no: pin.exec({ label: "No" }),
    blocking: pin.boolean({ label: "Blocking" }),
    warnings: pin.string({ label: "Warnings" }),
    buyTaxPct: pin.number({ label: "Buy tax %" }),
    sellTaxPct: pin.number({ label: "Sell tax %" }),
    riskScore: pin.number({ label: "Risk score" }),
  },
  config: z.object({
    maxTaxPct: percent.default(10),
    treatAdminControlsAsBlocking: z.boolean().default(false),
  }),
  sideEffect: "read",
  run: async ({ inputs, config, ctx }) => {
    const report = await ctx.safety.checkToken(inputs.token);
    const { blocking, warnings } = judgeToken(report, config);
    const symbol = inputs.token.symbol;
    const safe = blocking.length === 0;
    ctx.log(
      safe ? "info" : "warn",
      safe
        ? `${symbol} passed the safety check.`
        : `${symbol} failed the safety check: ${blocking.join("; ")}.`,
    );
    if (warnings.length > 0) {
      const admin = !config.treatAdminControlsAsBlocking && report.adminControls.length > 0;
      ctx.log(
        "warn",
        `${symbol} warnings: ${warnings.join("; ")}.${admin ? ` ${ADMIN_NOTE}` : ""}`,
      );
    }
    return {
      outputs: {
        blocking: !safe,
        // One warning per line, so it reads well in a Notify message.
        warnings: warnings.join("\n"),
        buyTaxPct: report.buyTaxPct,
        sellTaxPct: report.sellTaxPct,
        riskScore: report.riskScore,
      },
      next: safe ? "yes" : "no",
    };
  },
});
