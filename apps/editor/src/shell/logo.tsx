import type { ReactElement } from "react";

/**
 * The Hilo mark: an "h" made of one wire between two pins ("hilo" is Spanish for thread). The same
 * drawing as `public/hilo.svg` and `docs/assets/logo-*.svg`. Decorative: the wordmark next to it
 * carries the name.
 */
export function Logo(): ReactElement {
  return (
    <div className="flex items-center gap-2 text-base font-bold">
      <svg
        viewBox="3 2.75 26.5 26.5"
        className="size-[22px]"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
        aria-hidden="true"
        style={{ color: "var(--color-brand)" }}
      >
        <path d="M10 7v18M10 18.5c0-4.6 2.6-6.8 6.2-6.8 3.9 0 6.3 2.4 6.3 6.8V25" />
        <g fill="currentColor" stroke="none">
          <circle cx="10" cy="6.5" r="3.6" />
          <circle cx="22.5" cy="25.5" r="3.6" />
        </g>
      </svg>
      <span className="max-[1100px]:sr-only">Hilo</span>
    </div>
  );
}
