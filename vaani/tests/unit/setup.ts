import "@testing-library/jest-dom/vitest";

// jsdom doesn't implement layout APIs used for chat auto-scroll.
if (typeof Element !== "undefined" && !Element.prototype.scrollTo) {
  Element.prototype.scrollTo = function scrollTo() {};
}

import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
afterEach(() => cleanup());
