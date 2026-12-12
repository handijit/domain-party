import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library registers its cleanup and act environment only when test globals exist; the
// tests import the Vitest API explicitly, so both are set here.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom lacks what ui's components lean on: a modal <dialog>, scrolling an option into view and
// media queries. Each stand-in is the browser's quiet default.
if (HTMLDialogElement.prototype.showModal === undefined) {
  HTMLDialogElement.prototype.showModal = function showModal(
    this: HTMLDialogElement
  ): void {
    this.open = true;
  };
}
if (HTMLDialogElement.prototype.close === undefined) {
  HTMLDialogElement.prototype.close = function close(
    this: HTMLDialogElement
  ): void {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
}
if (Element.prototype.scrollIntoView === undefined) {
  Element.prototype.scrollIntoView = (): void => undefined;
}
if (window.matchMedia === undefined) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  });
}

// jsdom logs "not implemented" for these; ui's dialogs scroll the window and axe probes a canvas.
Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: (): void => undefined,
});
HTMLCanvasElement.prototype.getContext = (): null => null;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-platform");
});
