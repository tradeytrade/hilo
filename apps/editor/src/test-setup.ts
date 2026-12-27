import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom has no layout: React Flow only needs these to exist.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe(): void {
      // No layout to observe.
    }
    unobserve(): void {
      // No layout to observe.
    }
    disconnect(): void {
      // No layout to observe.
    }
  },
);
Element.prototype.scrollIntoView = () => undefined;

afterEach(() => {
  cleanup();
});
