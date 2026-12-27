import { clsx } from "clsx";
import { Slot } from "radix-ui";
import type { ButtonHTMLAttributes, ReactElement } from "react";

export type ButtonVariant = "default" | "primary" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  /** Render the single child element instead of a <button>, merging props (Radix Slot). */
  readonly asChild?: boolean;
}

const VARIANTS: Record<ButtonVariant, string> = {
  default: "border-line bg-panel-2 text-ink hover:bg-node",
  primary: "border-go bg-go font-semibold text-on-fill hover:bg-go-hover",
  ghost: "border-transparent bg-transparent text-muted hover:bg-panel-2 hover:text-ink",
};

export const BUTTON_BASE =
  "inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-[13px] whitespace-nowrap transition-colors " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand " +
  "disabled:cursor-not-allowed disabled:opacity-50";

export function Button({
  variant = "default",
  asChild = false,
  className,
  type = "button",
  ...props
}: ButtonProps): ReactElement {
  const classes = clsx(BUTTON_BASE, VARIANTS[variant], className);
  if (asChild) {
    return <Slot.Root className={classes} {...props} />;
  }
  return <button type={type} className={classes} {...props} />;
}
