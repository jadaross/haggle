// Fresh chrome mock + fake Vinted for every test. Tests that need a Vinted
// tab call `chrome._.addTab()`; the page's fetch is `globalThis.fakeVinted`.
import { beforeEach } from "vitest";
import { installChromeMock } from "./chrome-mock.js";
import { createStandardFakeVinted } from "./fake-vinted.js";

beforeEach(() => {
  const fv = createStandardFakeVinted();
  globalThis.fakeVinted = fv;
  installChromeMock({ fetch: fv.fetch });
});
