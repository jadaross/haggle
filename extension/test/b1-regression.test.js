import { describe, expect, it } from "vitest";
import { fetchItem } from "../lib/vinted-api.js";

describe("B1: fetchItem through the serialising executeScript mock", () => {
  it("documents the bug: the injected function can't reach extractItemFromRSC, so it returns a £0 stub", async () => {
    chrome._.addTab();
    const item = await fetchItem(null, "9000001", "Linen Shirt");
    expect(item.price).toBe(0); // the stub
    expect(item.brand_title).toBeNull();
  });

  // H0-03 replaces fetchItem with lib/items.js and flips this to a passing test.
  it.fails("returns the real price (fixed by H0-03)", async () => {
    chrome._.addTab();
    const item = await fetchItem(null, "9000001", "Linen Shirt");
    expect(Number(item.price_numeric || item.price)).toBe(12);
  });
});
